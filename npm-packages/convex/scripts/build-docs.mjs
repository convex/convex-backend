// Copies Convex's docs into the package's docs/ folder, so coding agents can
// read the docs for the installed version at node_modules/convex/docs/. The
// AGENTS.md block that `npx convex dev` writes points there.
//
// The pages are the docs site's MDX source, not rendered output, like Next.js
// ships in node_modules/next/dist/docs. Code samples the site pulls in with
// `<Snippet source={...} />` are inlined as fenced code blocks so they aren't
// lost. Images and generated API reference pages are left out.
//
// `index.md` at the top lists every page by title.
//
// Links between pages become relative paths inside the bundle, so agents stay
// on the docs for the installed version. Links to pages the bundle leaves out
// go to docs.convex.dev.
//
// The docs source only exists in the monorepo, not the open source mirror, so
// without it this warns and writes nothing; the CLI then writes no AGENTS.md
// block either. The publishing test checks a packed release has the docs.

import fs from "fs";
import path from "path";
import url from "url";
import { parseLiteral } from "./docs-literal.mjs";
import {
  CORE_API_RULES,
  assertDocsBudgets,
  buildGroupedIndex,
  buildKeyDocsSection,
  compactMarkdownTables,
  isExcludedTopDir,
  trimDuplicateComponentUrls,
} from "./docs-slim.mjs";
// From the build `prepack` runs first, so the CLI and this script agree on it.
import {
  AGENT_DOCS_AUTH_PAGE,
  AGENT_DOCS_FIRST_PAGE,
  AGENT_DOCS_INDEX_PAGE,
} from "../dist/esm/cli/codegen_templates/agentDocsPointer.js";

const __dirname = url.fileURLToPath(new URL(".", import.meta.url));
const convexDir = path.join(__dirname, "..");
const siteDir = path.join(convexDir, "..", "docs");
const sourceDir = path.join(siteDir, "docs");
const outDir = path.join(convexDir, "docs");
const SITE = "https://docs.convex.dev";
const AUTH_MD_URL = "https://convex.dev/auth.md";

// The page AGENTS.md tells agents to read first. It lives at
// `recipes/what-to-use-when.mdx` in the docs source and goes at the top of the
// bundle.
const FIRST_PAGE_SOURCE = path.join(
  "recipes",
  AGENT_DOCS_FIRST_PAGE.replace(/\.md$/, ".mdx"),
);

// Generated at docs build time (see npm-packages/docs/.gitignore).
const SKIPPED_DIRS = new Set([
  "api",
  path.join("cli", "reference"),
  "management-api",
  "deployment-api",
  "public-deployment-api",
]);

fs.rmSync(outDir, { recursive: true, force: true });

if (!fs.existsSync(sourceDir)) {
  console.warn(
    `build-docs: ${sourceDir} not found, so the package will ship without docs/.`,
  );
  process.exit(0);
}

let inlined = 0;
const leftAsIs = [];
const links = { local: 0, site: 0 };

const allPages = [...walk(sourceDir, "")]
  .filter((relative) => /\.mdx?$/.test(relative))
  .map((relative) => {
    const source = readText(path.join(sourceDir, relative));
    const out =
      relative === FIRST_PAGE_SOURCE ? AGENT_DOCS_FIRST_PAGE : relative;
    return { relative: toPosix(relative), source, out: toPosix(out) };
  });

// The package.json `files` list leaves out `test` folders, `*.test.*` files
// and the like wherever they are, so `npm pack` would drop these pages from
// docs/ too. Links to them go to the site instead.
const packedFilesExclude = JSON.parse(
  fs.readFileSync(path.join(convexDir, "package.json"), "utf8"),
).files.filter((pattern) => pattern.startsWith("!"));
function npmPackDrops(relative) {
  const parts = relative.split("/");
  return packedFilesExclude.some((pattern) => {
    const glob = pattern.slice(1);
    const re = new RegExp(
      "^" +
        glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*") +
        "$",
    );
    return glob.includes("/")
      ? re.test(relative)
      : parts.some((part) => re.test(part));
  });
}
function isExcludedFromBundle(relative) {
  return npmPackDrops(relative) || isExcludedTopDir(relative);
}
const pages = allPages.filter((page) => !isExcludedFromBundle(page.out));
// Site routes of the pages left out, for links to them.
const siteRouteByFile = new Map(
  allPages
    .filter((page) => isExcludedFromBundle(page.out))
    .map((page) => [page.relative, routeFor(page)]),
);

// Where each page lands in the bundle, by docs file path and by site URL.
const outByFile = new Map(pages.map((page) => [page.relative, page.out]));
const outByRoute = new Map(
  pages
    .filter((page) => !path.posix.basename(page.relative).startsWith("_"))
    .map((page) => [routeFor(page), page.out]),
);

// The docs page each bundle page comes from, for links relative to it.
const sourceOf = new Map(pages.map((page) => [page.out, page]));

// Kept out of `pages`, where its name would claim the site's `/auth` route.
const authMd = {
  relative: AGENT_DOCS_AUTH_PAGE,
  source: withLiveCopyNote(
    readText(path.join(siteDir, "static", AGENT_DOCS_AUTH_PAGE)),
  ),
  out: AGENT_DOCS_AUTH_PAGE,
};

let firstPageContent = "";
for (const page of pages) {
  if (page.out === AGENT_DOCS_FIRST_PAGE) {
    // The core rules, key docs map, and link to index.md go in after link
    // rewriting, which only knows pages from the docs source.
    firstPageContent = prepareFirstPage(rewriteLinks(page.source, page.out));
    write(page.out, firstPageContent);
  } else {
    const body = inlineSnippets(page.source, page.relative);
    write(page.out, rewriteLinks(body, page.out));
  }
}

if (!fs.existsSync(path.join(outDir, AGENT_DOCS_FIRST_PAGE))) {
  throw new Error(`build-docs: ${FIRST_PAGE_SOURCE} is missing from the docs.`);
}
if (pages.some((page) => page.out === AGENT_DOCS_INDEX_PAGE)) {
  throw new Error(
    `build-docs: a docs page would overwrite ${AGENT_DOCS_INDEX_PAGE}.`,
  );
}
write(AGENT_DOCS_AUTH_PAGE, authMd.source);
const indexContent = pageIndex();
assertDocsBudgets({ firstPageContent, indexContent });
write(AGENT_DOCS_INDEX_PAGE, indexContent);

console.log(
  `build-docs: wrote ${pages.length} pages to docs/, inlined ${inlined} code samples, ` +
    `pointed ${links.local} links inside the bundle and ${links.site} at ${SITE}` +
    (leftAsIs.length > 0
      ? `, left ${leftAsIs.length} samples as JSX (${[...new Set(leftAsIs)].join(", ")})`
      : ""),
);

/**
 * Grouped-by-folder index of bundled pages, omitting partials (`_*.mdx`) and
 * generated sub-reference folders listed in `INDEX_OMITTED_TOP_DIRS`.
 */
function pageIndex() {
  const hasConvexAuthApiOnDisk = pages.some((page) =>
    page.out.startsWith("convex-auth-api/"),
  );
  return buildGroupedIndex({
    pages: [...pages, authMd],
    firstPage: AGENT_DOCS_FIRST_PAGE,
    indexPage: AGENT_DOCS_INDEX_PAGE,
    titleOf,
    hasConvexAuthApiOnDisk,
  });
}

function titleOf({ relative, source }) {
  const title =
    frontmatterField(source, "title") ??
    /^# (.+)$/m.exec(source.replace(/^---\n[\s\S]*?\n---\n/, ""))?.[1] ??
    frontmatterField(source, "sidebar_label") ??
    path.posix.basename(relative).replace(/\.mdx?$/, "");
  return title.replace(/[[\]]/g, "").trim();
}

function toPosix(relative) {
  return relative.split(path.sep).join("/");
}

function readText(file) {
  return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

function frontmatterField(source, name) {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(source)?.[1] ?? "";
  const value = new RegExp(`^${name}:\\s*(.+)$`, "m").exec(frontmatter)?.[1];
  return value?.trim().replace(/^(["'])(.*)\1$/, "$2");
}

/**
 * The site URL Docusaurus gives a page (`routeBasePath: "/"`): its path
 * without the extension, the folder alone for `index`, `README` or a page
 * named after its folder, and `slug` or `id` from the frontmatter when set.
 */
function routeFor({ relative, source }) {
  const dir = path.posix.dirname(relative);
  const dirRoute = dir === "." ? "" : `/${dir}`;
  const slug = frontmatterField(source, "slug");
  if (slug !== undefined)
    return normalizeRoute(slug.startsWith("/") ? slug : `${dirRoute}/${slug}`);
  const base = path.posix.basename(relative).replace(/\.mdx?$/, "");
  if (["index", "README", path.posix.basename(dir)].includes(base))
    return normalizeRoute(dirRoute);
  return normalizeRoute(
    `${dirRoute}/${frontmatterField(source, "id") ?? base}`,
  );
}

function normalizeRoute(route) {
  const trimmed = route.replace(/\/+/g, "/").replace(/\/$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/**
 * Points `](/route)`, `](/file.mdx)`, `](https://docs.convex.dev/route)` and
 * relative links (`](./route)`, `](page.mdx)`) at the page's file in the
 * bundle, relative to `from`, or at the site when the bundle doesn't have
 * it. Code blocks are left alone.
 */
function rewriteLinks(body, from) {
  let fence = null;
  return body
    .split("\n")
    .map((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker !== undefined) {
        if (fence === null) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length)
          fence = null;
        return line;
      }
      if (fence !== null) return line;
      return line.replace(
        /\]\(([^)\s<>]+)(\s+"[^"]*")?\)/g,
        (match, target, title = "") => {
          const rewritten = rewriteLink(target, from, sourceOf.get(from));
          return rewritten === null ? match : `](${rewritten}${title})`;
        },
      );
    })
    .join("\n");
}

/**
 * Where `target`, linked from the bundle page `from` (the docs page
 * `source`), goes in the bundle, or null to leave it as written: other
 * sites, anchors on the same page, and relative links to things that aren't
 * pages (images and the like).
 */
function rewriteLink(target, from, source) {
  if (target === AUTH_MD_URL) return localLink(AGENT_DOCS_AUTH_PAGE, from, "");
  if (target.startsWith(SITE) || target.startsWith("/"))
    return rewriteSiteLink(target, from);
  if (/^[a-z][a-z0-9+.-]*:|^#|^\/\//i.test(target)) return null;
  return rewriteRelativeLink(target, from, source);
}

/**
 * Docusaurus takes a relative link two ways. One to an `.md` or `.mdx` file
 * is a file path, from the linking page's folder, the docs folder or the
 * site folder. Anything else is a URL, relative to the linking page's URL.
 * Folder pages (`indexes/indexes.mdx` at `/indexes`) are tried from their
 * folder too, as the site's links from them expect.
 */
function rewriteRelativeLink(target, from, source) {
  const [, rawPath, suffix] = /^([^#?]*)(.*)$/.exec(target);
  if (/\.mdx?$/.test(rawPath)) {
    const dir = path.posix.dirname(source.relative);
    for (const candidate of [
      path.posix.join(dir, rawPath),
      path.posix.normalize(rawPath),
      path.posix.normalize(rawPath).replace(/^docs\//, ""),
    ]) {
      const out = outByFile.get(candidate);
      if (out !== undefined) return localLink(out, from, suffix);
      const route = siteRouteByFile.get(candidate);
      if (route !== undefined) {
        links.site++;
        return SITE + route + suffix;
      }
    }
    const route = new URL(rawPath, SITE + routeFor(source)).pathname;
    links.site++;
    return SITE + route.replace(/\.mdx?$/, "") + suffix;
  }
  if (path.posix.extname(rawPath) !== "") return null;
  const pageRoute = routeFor(source);
  const routes = [
    new URL(rawPath, SITE + pageRoute).pathname,
    new URL(rawPath, SITE + pageRoute + "/").pathname,
  ].map(normalizeRoute);
  for (const route of routes) {
    const out = outByRoute.get(route);
    if (out !== undefined) return localLink(out, from, suffix);
  }
  links.site++;
  return SITE + routes[0] + suffix;
}

function localLink(out, from, suffix) {
  links.local++;
  const relative = path.posix.relative(path.posix.dirname(from), out);
  return (relative.startsWith(".") ? relative : `./${relative}`) + suffix;
}

function rewriteSiteLink(target, from) {
  const sitePath = target.startsWith(SITE)
    ? target.slice(SITE.length) || "/"
    : target;
  const [, rawPath, suffix] = /^([^#?]*)(.*)$/.exec(sitePath);
  const pathname = normalizeRoute(rawPath);
  // Docusaurus also takes a link to a source file, from the docs folder or
  // the site folder.
  const isFile = /\.mdx?$/.test(pathname);
  const file = pathname.replace(/^\/(docs\/)?/, "");
  const out = isFile ? outByFile.get(file) : outByRoute.get(pathname);
  if (out === undefined) {
    links.site++;
    const route = isFile
      ? (siteRouteByFile.get(file) ?? pathname.replace(/\.mdx?$/, ""))
      : rawPath;
    return SITE + route + suffix;
  }
  return localLink(out, from, suffix);
}

function* walk(root, relative) {
  for (const entry of fs.readdirSync(path.join(root, relative), {
    withFileTypes: true,
  })) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(child)) yield* walk(root, child);
    } else {
      yield child;
    }
  }
}

function write(relative, content) {
  const target = path.join(outDir, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function withLiveCopyNote(source) {
  const note = `This copy came with the installed version of Convex. If a step fails, read the current one at ${SITE}/${AGENT_DOCS_AUTH_PAGE}.`;
  return source.replace(/^# .+\n/, (heading) => `${heading}\n${note}\n`);
}

function stripFrontmatter(source) {
  const match = /^---\n[\s\S]*?\n---\n+/.exec(source);
  return match ? source.slice(match[0].length) : source;
}

// Inject npm-only core API rules, key-doc paths, and the fallback index link
// without adding npm-only paths to the public web docs source.
function prepareFirstPage(source) {
  let body = compactMarkdownTables(
    trimDuplicateComponentUrls(stripFrontmatter(source)),
  );
  const pointer =
    "Core syntax and conventions for this version are at the bottom — **only open another guide in this folder when you need a specific feature or API not covered here.**";
  const online = `To deploy or host the app online when your user has no Convex account, follow [${AGENT_DOCS_AUTH_PAGE}](./${AGENT_DOCS_AUTH_PAGE}). You can do it without an account, and they can claim the project later.`;
  const notes = `${pointer}\n\n${online}`;
  body = /\n+## /.test(body)
    ? body.replace(/\n+(?=## )/, `\n\n${notes}\n\n`)
    : `${body.trimEnd()}\n\n${notes}\n`;
  return `${body.trimEnd()}\n${CORE_API_RULES}\n${buildKeyDocsSection(outByFile, AGENT_DOCS_INDEX_PAGE)}`;
}

/**
 * Replaces each `<Snippet source={x} ... />` whose source is a
 * `!!raw-loader!` import with a fenced code block, then drops the imports
 * nothing uses any more. Mirrors what `npm-packages/docs/src/snippet.tsx`
 * renders, minus line highlighting.
 */
function inlineSnippets(source, relative) {
  const imports = new Map();
  for (const match of source.matchAll(
    /^import (\w+) from "!!raw-loader!@site\/([^"]+)";\n/gm,
  )) {
    imports.set(match[1], path.join(siteDir, match[2]));
  }
  if (imports.size === 0 && !source.includes("<Snippet")) return source;

  let body = replaceSnippetTags(source, (tag, attrs) => {
    const props = parseProps(attrs);
    const file = props?.source?.ident && imports.get(props.source.ident);
    const text =
      typeof props?.source?.value === "string"
        ? props.source.value
        : file && fs.existsSync(file)
          ? readText(file)
          : null;
    if (text === null) {
      leftAsIs.push(relative);
      return tag;
    }
    let code = renderSnippet(text, {
      snippet: props.snippet?.value,
      prefix: props.prefix?.value,
      suffix: props.suffix?.value,
    });
    for (const [pattern, replacement] of props.replacements?.value ?? []) {
      code = code.replaceAll(pattern, replacement);
    }
    const title = props.title?.value;
    const language =
      { rs: "rust", jsonl: "json" }[title?.match(/\.([^.]+)$/)?.[1]] ??
      title?.match(/\.([^.]+)$/)?.[1] ??
      "tsx";
    inlined++;
    const fence = code.includes("```") ? "````" : "```";
    return `${fence}${language}${title ? ` title="${title}"` : ""}\n${code}\n${fence}`;
  });

  for (const ident of imports.keys()) {
    // Still used as a JSX value (`source={X}` or `>{X}<`). A bare `{ X }`
    // can be an import inside an inlined code sample.
    if (!new RegExp(`(=|>\\s*)\\{\\s*${ident}\\s*\\}`).test(body)) {
      body = body.replace(new RegExp(`^import ${ident} from .*\\n`, "m"), "");
    }
  }
  return body;
}

/**
 * Calls `replace` with each self-closing `<Snippet ... />` tag and its
 * attributes. A `/>` inside an attribute's quotes or braces doesn't end it.
 */
function replaceSnippetTags(source, replace) {
  const open = "<Snippet";
  let result = "";
  let i = 0;
  for (;;) {
    const start = source.indexOf(open, i);
    if (start === -1) return result + source.slice(i);
    const attrsStart = start + open.length;
    const end = /\w/.test(source[attrsStart] ?? "")
      ? -1
      : tagEnd(source, attrsStart);
    if (end === -1) {
      result += source.slice(i, attrsStart);
      i = attrsStart;
      continue;
    }
    result +=
      source.slice(i, start) +
      replace(source.slice(start, end + 2), source.slice(attrsStart, end));
    i = end + 2;
  }
}

/** The index of the `/>` that closes a tag whose attributes start at `from`. */
function tagEnd(text, from) {
  let depth = 0;
  let quote = null;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && depth > 0) i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") {
      if (depth > 0 || c === '"') quote = c;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      depth--;
    } else if (c === ">" && depth === 0) {
      return text[i - 1] === "/" ? i - 1 : -1;
    }
  }
  return -1;
}

/**
 * Parses JSX attributes into `{ ident }` for a bare identifier or `{ value }`
 * for a literal. Returns null if any attribute is something else, so the tag
 * is left as it was.
 */
function parseProps(attrs) {
  const props = {};
  let i = 0;
  while (i < attrs.length) {
    while (i < attrs.length && /\s/.test(attrs[i])) i++;
    if (i >= attrs.length) break;
    const nameMatch = /^(\w+)=/.exec(attrs.slice(i));
    if (!nameMatch) return null;
    const name = nameMatch[1];
    i += nameMatch[0].length;
    if (attrs[i] === '"') {
      const end = attrs.indexOf('"', i + 1);
      if (end === -1) return null;
      props[name] = { value: attrs.slice(i + 1, end) };
      i = end + 1;
    } else if (attrs[i] === "{") {
      const end = matchingBrace(attrs, i);
      if (end === -1) return null;
      const expression = attrs.slice(i + 1, end).trim();
      const value = parseExpression(expression);
      if (value === undefined) return null;
      props[name] = value;
      i = end + 1;
    } else {
      return null;
    }
  }
  return props;
}

function matchingBrace(text, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Attribute values are literals (strings, template literals, arrays, regexes
// for `replacements`), read without running them. Anything else leaves the
// tag as it was.
function parseExpression(expression) {
  if (/^\w+$/.test(expression)) return { ident: expression };
  try {
    return { value: parseLiteral(expression) };
  } catch {
    return undefined;
  }
}

// The `// @snippet start <name>` / `// @skipNextLine` handling from
// npm-packages/docs/src/snippet.tsx.
function renderSnippet(source, { snippet, prefix, suffix }) {
  const lines = source.split("\n");
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith("// @skipNextLine")) {
      i++;
      continue;
    }
    kept.push(lines[i]);
  }
  const spans = new Map();
  const open = new Map();
  const code = [];
  for (const line of kept) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith("// @snippet") ||
      trimmed.startsWith("{/* @snippet")
    ) {
      const [, , command, name] = trimmed.split(" ");
      if (command === "start") open.set(name, code.length);
      else spans.set(name, { start: open.get(name), end: code.length });
    } else {
      code.push(line);
    }
  }
  if (!snippet) return code.join("\n").trimEnd();
  const names = Array.isArray(snippet) ? snippet : [snippet];
  const selected = [
    ...(prefix?.split("\n") ?? []),
    ...names.flatMap((name) => {
      const span = spans.get(name);
      if (!span) throw new Error(`build-docs: no snippet named ${name}`);
      return code.slice(span.start, span.end);
    }),
    ...(suffix?.split("\n") ?? []),
  ];
  return dedent(selected).join("\n").trimEnd();
}

function dedent(lines) {
  const indents = lines
    .filter((line) => line.trim().length > 0)
    .map((line) => /^\s*/.exec(line)[0].length);
  const min = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(min));
}
