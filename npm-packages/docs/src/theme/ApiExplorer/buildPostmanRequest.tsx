/*
 * Wrap buildPostmanRequest to insert the `Convex` prefix into the Authorization header for Deployment API endpoints.
 * Note that the security schemes for the Deployment API and Management API have the same names, but the Deployment
 * API is configured as using an API key in header, while the Management API uses Bearer Auth.
 */

import buildPostmanRequest from "@theme-original/ApiExplorer/buildPostmanRequest";

// TODO: hardcoded because openapi-typescript doesn't support generating types for securitySchemes yet
const SECURITY_SCHEMES = [
  "Deploy Key",
  "OAuth Project Token",
  "OAuth Team Token",
  "Team Token",
];

export default function buildPostmanRequestWrapper(postman, _options) {
  const options = structuredClone(_options);
  const { auth } = options;
  const selectedAuth =
    auth.selected === undefined ? [] : auth.options[auth.selected];
  for (const a of selectedAuth) {
    if (SECURITY_SCHEMES.includes(a.key)) {
      // Deployment API endpoints include an `apiKey` field, while Management API endpoints will include
      // a `token` fields.
      const apiKey = auth.data[a.key].apiKey;
      // We only want to add the `Convex ` prefix for Deployment API endpoints
      if (!apiKey || apiKey.startsWith("Convex")) {
        continue;
      }
      auth.data[a.key].apiKey = `Convex ${apiKey}`;
    }
  }

  const request = buildPostmanRequest(postman, options);
  const formdata = request.body?.formdata;
  if (
    request.body?.mode === "formdata" &&
    formdata &&
    options.body.type === "form"
  ) {
    const isFile = ({ key }: { key: string }) => {
      const type = options.body.content[key]?.type;
      return type === "file" || type === "file[]";
    };
    // Streaming imports need the options before the file.
    formdata.repopulate([
      ...formdata.filter((part) => !isFile(part)),
      ...formdata.filter(isFile),
    ]);
  }
  return request;
}
