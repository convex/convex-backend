import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { assert, expect, it, onTestFinished, vi } from "vitest";
import * as utils from "../cli/lib/utils/utils.js";
import { oneoffContext } from "./context.js";
import { RecordingFs } from "./fs.js";
import { bundle } from "./index.js";

const dependency = "@fixture/external";

async function installPackage(projectDir: string, version: string) {
  const packageDir = path.join(projectDir, "node_modules", dependency);
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    path.join(packageDir, "package.json"),
    JSON.stringify({ name: dependency, version, type: "module" }),
  );
  await writeFile(path.join(packageDir, "index.js"), "export const value = 1;");
}

async function workspaceFixture() {
  const root = await mkdtemp(path.join(tmpdir(), "convex-externals-"));
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const workspace = path.join(root, "apps", "example");
  const convexDir = path.join(workspace, "convex");
  const entryPoint = path.join(convexDir, "action.js");
  await mkdir(convexDir, { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ private: true, workspaces: ["apps/*"] }),
  );
  await writeFile(
    path.join(workspace, "package.json"),
    JSON.stringify({ dependencies: { [dependency]: "*" } }),
  );
  await writeFile(
    entryPoint,
    `"use node"; export { value } from "${dependency}";`,
  );

  const config = vi.spyOn(utils, "findParentConfigs").mockResolvedValue({
    parentPackageJson: path.join(workspace, "package.json"),
  });
  onTestFinished(() => {
    config.mockRestore();
  });
  const ctx = await oneoffContext({ skipAuth: true });
  return {
    root,
    workspace,
    ctx,
    build: () =>
      bundle({
        ctx,
        dir: convexDir,
        entryPoints: [entryPoint],
        generateSourceMaps: false,
        platform: "node",
        externalPackagesAllowList: [dependency],
      }),
  };
}

it.each([
  { layout: "hoisted", workspaceVersion: undefined, expectedVersion: "1.0.0" },
  {
    layout: "workspace-local",
    workspaceVersion: "2.0.0",
    expectedVersion: "2.0.0",
  },
])(
  "externalizes the $layout dependency",
  async ({ workspaceVersion, expectedVersion }) => {
    const { root, workspace, build } = await workspaceFixture();
    await installPackage(root, "1.0.0");
    if (workspaceVersion) {
      await installPackage(workspace, workspaceVersion);
    }

    const result = await build();
    expect(result.externalDependencies).toEqual(
      new Map([[dependency, expectedVersion]]),
    );
    expect(result.bundledModuleNames.has(dependency)).toBe(false);
  },
);

it.each(["workspace", "ancestor"])(
  "rebuilds when a closer %s installation is added",
  async (location) => {
    const { root, workspace, ctx, build } = await workspaceFixture();
    await installPackage(root, "1.0.0");
    const fs = new RecordingFs(false);
    ctx.fs = fs;
    const initial = await build();
    expect(initial.externalDependencies).toEqual(
      new Map([[dependency, "1.0.0"]]),
    );
    const observations = fs.finalize();
    assert(observations !== "invalidated");

    // No node_modules exists here until the new installation is added.
    const installDir =
      location === "workspace" ? workspace : path.dirname(workspace);
    await installPackage(installDir, "2.0.0");
    expect(
      observations.overlaps({
        name: "addDir",
        absPath: path.join(installDir, "node_modules", dependency),
      }).overlaps,
    ).toBe(true);

    ctx.fs = new RecordingFs(false);
    const rebuilt = await build();
    expect(rebuilt.externalDependencies).toEqual(
      new Map([[dependency, "2.0.0"]]),
    );
    expect(rebuilt.bundledModuleNames.has(dependency)).toBe(false);
  },
);
