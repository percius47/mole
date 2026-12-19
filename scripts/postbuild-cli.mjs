#!/usr/bin/env node
/**
 * Ensure the published CLI bin is executable with a Node shebang.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(root, "dist", "cli", "index.js");

if (!fs.existsSync(cliPath)) {
  console.error(`postbuild-cli: missing ${cliPath}`);
  process.exit(1);
}

const SHEBANG = "#!/usr/bin/env node\n";
let source = fs.readFileSync(cliPath, "utf8");
if (!source.startsWith("#!")) {
  source = SHEBANG + source;
  fs.writeFileSync(cliPath, source, "utf8");
}
fs.chmodSync(cliPath, 0o755);
console.log(`postbuild-cli: ensured shebang + executable bit on ${cliPath}`);
