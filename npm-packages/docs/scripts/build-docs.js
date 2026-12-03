const { execFileSync, execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// Where release builds publish the commit their reference pages document, so
// that scripts/should-build.sh can tell whether production is up to date with
// the release's tag. Unlinked, and served with `X-Robots-Tag: noindex`.
const REFERENCE_SOURCE_FILE = "build/api/_internal/reference-source.txt";

async function buildDocs() {
  // Resolved once so that the published commit is the one Docusaurus documents
  // even if the release's tag is pushed during the build.
  let referenceCommit = null;
  if (process.env.CONVEX_DOCS_REFERENCE_SOURCE === "release") {
    referenceCommit =
      process.env.CONVEX_DOCS_REFERENCE_COMMIT ||
      execFileSync("node", ["scripts/reference-source.js"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "inherit"],
      })
        .trim()
        .split("\n")
        .pop();
    process.env.CONVEX_DOCS_REFERENCE_COMMIT = referenceCommit;
  }

  console.log("📁 Cleaning docs/api directory...");
  execSync("npx rimraf docs/api", { stdio: "inherit" });

  console.log("🧹 Preparing OpenAPI specs (drop alpha, mark beta)...");
  execSync("node scripts/prepare-openapi-specs.js", { stdio: "inherit" });

  console.log("📚 Generating platform API documentation...");
  execSync("npm run generate-platform-api", { stdio: "inherit" });

  console.log("🔨 Building Docusaurus site...");
  execSync("docusaurus build", { stdio: "inherit" });

  if (referenceCommit !== null) {
    console.log(`🔖 Publishing the documented commit (${referenceCommit})...`);
    fs.mkdirSync(path.dirname(REFERENCE_SOURCE_FILE), { recursive: true });
    fs.writeFileSync(REFERENCE_SOURCE_FILE, `${referenceCommit}\n`);
  }

  console.log("📝 Generating HTTP API Markdown from the OpenAPI specs...");
  execSync("node scripts/openapi-markdown.js", { stdio: "inherit" });
}

buildDocs();
