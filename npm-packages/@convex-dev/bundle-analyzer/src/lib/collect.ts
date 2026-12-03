import fs from "fs";
import path from "path";
import { Build, BundleResult } from "./bundleResult.js";
import {
  BuildRecord,
  CollectedBundle,
  ExternalPackageInfo,
  InputAttribution,
  ModuleSizes,
  modulePathFromMetafileOutput,
} from "./model.js";
import { analyzerConvexVersion } from "./bundle.js";
import { InputSourceMaps, attributeModuleSourceMap } from "./sourceMap.js";

export function collectBundle(input: BundleResult): CollectedBundle {
  return {
    projectRoot: input.projectRoot,
    convexVersion: analyzerConvexVersion,
    includeSourcesContent: input.includeSourcesContent,
    builds: measureBuilds(input.projectRoot, input.builds),
    ...(input.nodeExternalPackages && {
      nodeExternalPackages: input.nodeExternalPackages,
    }),
  };
}

export function measureBuilds(root: string, builds: Build[]): BuildRecord[] {
  const attributor = new PackageAttributor(root);
  const inputSourceMaps = new InputSourceMaps(root);
  return builds.map((m) => {
    const attribution = new Map<string, InputAttribution>();
    for (const inputPath of Object.keys(m.metafile.inputs)) {
      attribution.set(
        inputPath,
        attributor.attribute(inputPath, m.component.directory),
      );
    }
    const externalPackages: ExternalPackageInfo[] = Object.entries(
      m.externalDependencies,
    ).map(([name, version]) => ({
      name,
      version,
      diskBytes: attributor.installedPackageBytes(name, m.component.directory),
    }));
    return {
      component: {
        definitionPath: m.component.definitionPath,
        label: m.component.label,
        isRoot: m.component.isRoot,
      },
      kind: m.kind,
      metafile: m.metafile,
      modules: measureModules(m, inputSourceMaps),
      attribution,
      externalPackages,
    };
  });
}

function measureModules(
  m: Build,
  inputSourceMaps: InputSourceMaps,
): Map<string, ModuleSizes> {
  const outputInputs = new Map<string, string[]>();
  for (const [key, output] of Object.entries(m.metafile.outputs)) {
    outputInputs.set(
      modulePathFromMetafileOutput(key),
      Object.keys(output.inputs),
    );
  }
  const modules = new Map<string, ModuleSizes>();
  for (const mod of m.modules) {
    const map = mod.sourceMap;
    const attribution =
      map === undefined
        ? {
            bytesByInput: new Map(),
            overheadBytes: 0,
            unmatchedBytesBySource: new Map(),
          }
        : attributeModuleSourceMap(
            map,
            mod.path,
            outputInputs.get(mod.path) ?? [],
            (input) => inputSourceMaps.originalSources(input),
          );
    modules.set(mod.path, {
      codeBytes: Buffer.byteLength(mod.source),
      sourceMapBytes: map === undefined ? 0 : Buffer.byteLength(map),
      sourceMapBytesByInput: attribution.bytesByInput,
      sourceMapOverheadBytes: attribution.overheadBytes,
      sourceMapUnmatchedBytesBySource: attribution.unmatchedBytesBySource,
    });
  }
  return modules;
}

type PackageJsonInfo = { dir: string; name: string; version: string | null };

/**
 * esbuild resolves symlinks, so package ownership follows package.json files
 * rather than node_modules path segments. Versionless manifests named after
 * an enclosing package's subpath belong to that enclosing package.
 */
class PackageAttributor {
  private packagesByDir = new Map<string, PackageJsonInfo | null>();
  private projectPackage: PackageJsonInfo | null;

  constructor(private root: string) {
    this.projectPackage = this.nearestPackage(path.join(root, "x"));
  }

  attribute(inputPath: string, componentDir: string): InputAttribution {
    const none = { packageName: null, packageVersion: null, packageDir: null };
    if (/^[\w-]+:/.test(inputPath) || inputPath.includes("(disabled):")) {
      return { origin: "virtual", ...none };
    }
    const abs = path.resolve(this.root, inputPath);
    const own = {
      origin: abs.split(path.sep).includes("_generated")
        ? ("generated" as const)
        : ("app" as const),
      ...none,
    };
    if (isWithin(abs, path.resolve(this.root, componentDir))) {
      return own;
    }
    const pkg = this.nearestPackage(abs);
    if (!pkg || pkg.dir === this.projectPackage?.dir) {
      return own;
    }
    return {
      origin: pkg.name === "convex" ? "convex" : "npm",
      packageName: pkg.name,
      packageVersion: pkg.version,
      packageDir: toPosix(path.relative(this.root, pkg.dir)),
    };
  }

  /** Resolves `name` from `fromDir` the way Node does and sizes its directory. */
  installedPackageBytes(name: string, fromDir: string): number | null {
    let dir = path.resolve(this.root, fromDir);
    while (true) {
      const candidate = path.join(dir, "node_modules", name);
      if (fs.existsSync(candidate)) {
        return directorySize(candidate);
      }
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }

  private nearestPackage(file: string): PackageJsonInfo | null {
    return this.packageAbove(path.dirname(file));
  }

  private packageAbove(dir: string): PackageJsonInfo | null {
    const cached = this.packagesByDir.get(dir);
    if (cached !== undefined) return cached;
    const pkg = readNamedPackageJson(dir);
    const parent = path.dirname(dir);
    const installationRoot =
      path.basename(parent) === "node_modules" ||
      (path.basename(parent).startsWith("@") &&
        path.basename(path.dirname(parent)) === "node_modules");
    let found = pkg;
    if (!pkg || (!pkg.version && !installationRoot)) {
      const above = parent === dir ? null : this.packageAbove(parent);
      if (
        !pkg ||
        (above &&
          (pkg.name === above.name || pkg.name.startsWith(`${above.name}/`)))
      ) {
        found = above;
      }
    }
    this.packagesByDir.set(dir, found);
    return found;
  }
}

function readNamedPackageJson(dir: string): PackageJsonInfo | null {
  try {
    const json = JSON.parse(
      fs.readFileSync(path.join(dir, "package.json"), "utf8"),
    );
    if (typeof json.name !== "string") return null;
    return {
      dir,
      name: json.name,
      version: typeof json.version === "string" ? json.version : null,
    };
  } catch {
    return null;
  }
}

/**
 * Sums file sizes under `dir`, following `dir` itself if it's a symlink but
 * not symlinks inside it, which in pnpm installs point at other packages.
 */
export function directorySize(dir: string): number {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    }
  }
  return total;
}

export type InstalledSize = {
  bytes: number;
  /**
   * Some package installed with them ships compiled code: a `.node` addon,
   * a shared library, an executable, or a `binding.gyp` to build one.
   * Bundling can't include those.
   */
  native: boolean;
};

/**
 * Installed size of the packages `node_modules/<name>` resolves to from
 * `fromDir`, and of every package their `dependencies`,
 * `optionalDependencies` and `peerDependencies` resolve to, each installed
 * directory counted once. Like `npm install`, it skips peers
 * `peerDependenciesMeta` marks optional. Each package's own nested `node_modules` counts
 * through the dependencies resolved into it. The server installs packages
 * for Linux, so packages with per-platform binaries can differ in size.
 * `cache` keeps each directory's measurements across calls.
 */
export function installedSizeWithDependencies(
  names: Iterable<string>,
  fromDir: string,
  cache = new Map<string, InstalledSize>(),
): InstalledSize {
  const seen = new Set<string>();
  const queue = [...names].map((name) => ({ name, from: fromDir }));
  const total: InstalledSize = { bytes: 0, native: false };
  while (queue.length > 0) {
    const { name, from } = queue.pop()!;
    const dir = resolvePackageDir(name, from);
    if (dir === null || seen.has(dir)) continue;
    seen.add(dir);
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    } catch {
      pkg = {};
    }
    let own = cache.get(dir);
    if (own === undefined) {
      own = packageOwnSize(dir);
      if (pkg.gypfile) own.native = true;
      cache.set(dir, own);
    }
    total.bytes += own.bytes;
    total.native ||= own.native;
    for (const key of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const dep of Object.keys(pkg[key] ?? {})) {
        if (
          key === "peerDependencies" &&
          pkg.peerDependenciesMeta?.[dep]?.optional
        )
          continue;
        queue.push({ name: dep, from: dir });
      }
    }
  }
  return total;
}

function resolvePackageDir(name: string, fromDir: string): string | null {
  let dir = path.resolve(fromDir);
  while (true) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(candidate)) {
      try {
        return fs.realpathSync(candidate);
      } catch {
        return null;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** A package directory's files, without its nested `node_modules`. */
function packageOwnSize(dir: string): InstalledSize {
  const size: InstalledSize = { bytes: 0, native: false };
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!(current === dir && entry.name === "node_modules"))
          stack.push(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        size.bytes += stat.size;
        if (!size.native && isCompiledCode(full, stat.mode)) size.native = true;
      }
    }
  }
  return size;
}

const COMPILED_EXTENSION = /\.(node|so(\.\d+)*|dylib|dll|exe)$/;

/** ELF, Mach-O (32- and 64-bit, either byte order, universal) and PE. */
const EXECUTABLE_MAGIC = [
  [0x7f, 0x45, 0x4c, 0x46],
  [0xfe, 0xed, 0xfa, 0xce],
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe],
  [0x4d, 0x5a],
];

/**
 * Unix executables like esbuild's platform binaries have no telltale
 * extension, so files with an executable bit are identified by their
 * headers. Windows reports no executable bits, so `.exe` goes by extension.
 */
function isCompiledCode(file: string, mode: number): boolean {
  const name = path.basename(file);
  if (name === "binding.gyp" || COMPILED_EXTENSION.test(name)) return true;
  if ((mode & 0o111) === 0) return false;
  const header = Buffer.alloc(4);
  let read = 0;
  try {
    const fd = fs.openSync(file, "r");
    try {
      read = fs.readSync(fd, header, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
  return EXECUTABLE_MAGIC.some(
    (magic) => read >= magic.length && magic.every((b, i) => header[i] === b),
  );
}

function isWithin(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}
