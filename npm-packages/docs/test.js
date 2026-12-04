// This file contains tests for specific docs regressions.

const fs = require("fs");

// Docs contain docstrings, which requires typedoc-plugin-markdown and typedoc to play nice.
// https://linear.app/convex/issue/CX-1825/docstrings-broken-in-docs
const builtDoc = "build/api/modules/react/index.html";
const doc = fs.readFileSync(builtDoc, { encoding: "utf-8" });
const needle = "This module contains:";
if (!doc.includes(needle)) {
  throw new Error(
    `File ${builtDoc} does not contain '${needle}'. Maybe the 'typedoc' peer dependency of typedoc-plugin-markdown is not fulfilled? (or maybe the docs changed)`,
  );
}

// Check that typeParams specifically make it into the docs; this broke in typedoc-plugin-markdown
// https://github.com/tgreyuk/typedoc-plugin-markdown/issues/326
const builtDoc2 = "build/api/classes/server.Expression/index.html";
const doc2 = fs.readFileSync(builtDoc2, { encoding: "utf-8" });
const needle2 = "The type that this expression evaluates to.";
if (!doc2.includes(needle2)) {
  throw new Error(
    `File ${builtDoc2} does not contain '${needle2}'. Maybe this stoped working again (or maybe the docs changed, in which case update this test)`,
  );
}

// Vercel applies redirects before it serves files, so a redirect whose source
// matches the path of a page hides that page. This checks the pages that
// llms.txt lists, in their HTML and Markdown versions, against the redirects in
// vercel.ts. URLPattern reads the same path syntax as Vercel's `source`.
// https://github.com/convex/convex-backend/issues/680
async function checkNoRedirectHidesAPage() {
  // URLPattern is a global from Node 24 on, and the docs still support Node 22.
  if (typeof URLPattern === "undefined") {
    console.log("Skipping the redirect check: it needs Node 24 or later.");
    return;
  }

  const { default: vercelConfig } = await import("./vercel.ts");
  const redirects = vercelConfig.redirects.map((redirect) => ({
    destination: redirect.destination,
    pattern: new URLPattern({ pathname: redirect.source }),
  }));

  const site = "https://docs.convex.dev";
  const llmsTxt = fs.readFileSync("build/llms.txt", { encoding: "utf-8" });
  const pagePaths = [];
  for (const [, link] of llmsTxt.matchAll(/\]\(([^)\s]+\.md)\)/g)) {
    const url = new URL(link, site);
    if (url.origin === site) {
      pagePaths.push(url.pathname, url.pathname.slice(0, -".md".length));
    }
  }
  if (pagePaths.length === 0) {
    throw new Error("build/llms.txt lists no Markdown pages of the docs");
  }

  const hiddenPages = [];
  for (const pathname of pagePaths) {
    const redirect = redirects.find(({ pattern }) =>
      pattern.test({ pathname }),
    );
    if (redirect !== undefined) {
      hiddenPages.push(`${pathname} -> ${redirect.destination}`);
    }
  }
  if (hiddenPages.length > 0) {
    throw new Error(
      `Redirects in vercel.ts hide these pages of build/llms.txt:\n${hiddenPages.join("\n")}`,
    );
  }
}

checkNoRedirectHidesAPage().then(() => {
  console.log("docs regression spot-check passed");
});
