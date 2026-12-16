import { accessSync, writeFileSync } from "node:fs";

accessSync("dist-companion/companion/src/index.js");
accessSync("dist-companion/packages/contracts/device-routes.js");
writeFileSync("dist-companion/index.js", 'import "./companion/src/index.js";\n');
