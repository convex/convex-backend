#!/usr/bin/env node
import { createRequire } from "node:module";

// Load the bundle with `require` because it's faster than `import()`. When
// importing a CommonJS file, Node.js parses it an extra time to detect its named
// exports, which takes about 90 ms for this 7 MB bundle.
createRequire(import.meta.url)("../dist/cli.bundle.cjs");
