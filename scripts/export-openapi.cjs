"use strict";

const fs = require("node:fs");
const path = require("node:path");

const repositoryRoot = path.resolve(__dirname, "..");
process.chdir(repositoryRoot);

require("ts-node/register");
require("tsconfig-paths/register");

const { swaggerSpec } = require("../src/config/swagger");
const packageMetadata = require("../package.json");

if (!swaggerSpec.paths || Object.keys(swaggerSpec.paths).length === 0) {
  throw new Error("OpenAPI export aborted: no documented API paths found");
}

const exportedSpec = JSON.parse(JSON.stringify(swaggerSpec));
exportedSpec.info.version = packageMetadata.version;

// This is a source contract artifact, not a pointer to a live deployment.
// Never allow API_URL from a developer or hosting environment into this file.
exportedSpec.servers = [
  {
    url: "http://localhost:5000",
    description: "Local development only; no deployed API is implied",
  },
];

for (const route of Object.keys(exportedSpec.paths)) {
  if (!route.startsWith("/api/")) {
    throw new Error(`OpenAPI export aborted: non-public route ${route}`);
  }
}

const outputPath = path.join(repositoryRoot, "docs", "openapi.json");
fs.writeFileSync(
  outputPath,
  `${JSON.stringify(exportedSpec, null, 2)}\n`,
  "utf8",
);

console.log(
  `Exported ${Object.keys(exportedSpec.paths).length} API paths to ${path.relative(repositoryRoot, outputPath)} (version ${exportedSpec.info.version})`,
);
