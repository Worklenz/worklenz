import fs from "fs";
import path from "path";
import { buildPublicApiOpenApiSpec } from "../src/public-api/openapi-spec";

const outPath = path.resolve(__dirname, "../src/public-api/openapi.json");
const spec = buildPublicApiOpenApiSpec();
fs.writeFileSync(outPath, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
console.log(`Generated ${outPath}`);
