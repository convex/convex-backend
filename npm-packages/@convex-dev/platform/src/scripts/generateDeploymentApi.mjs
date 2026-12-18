import { readFile, writeFile } from "node:fs/promises";
import openapiTS, { astToString, COMMENT_HEADER } from "openapi-typescript";
import ts from "typescript";

const spec = new URL("../../deployment-openapi.json", import.meta.url);
const output = new URL("../generatedDeploymentApi.ts", import.meta.url);
const ast = await openapiTS(spec, {
  rootTypes: true,
  rootTypesNoSchemaPrefix: true,
  transform(schema, { path }) {
    if (
      schema.format === "binary" &&
      path?.endsWith("/application~1octet-stream")
    ) {
      return ts.factory.createUnionTypeNode([
        ts.factory.createTypeReferenceNode("Blob"),
        ts.factory.createTypeReferenceNode("BufferSource"),
      ]);
    }
  },
});
const generated = COMMENT_HEADER + astToString(ast);

if (process.argv.includes("--check")) {
  if ((await readFile(output, "utf8")) !== generated) {
    throw new Error("Generated deployment API types are out of date");
  }
} else {
  await writeFile(output, generated);
}
