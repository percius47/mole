import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, "src");
const dist = path.join(root, "dist");
fs.mkdirSync(dist, { recursive: true });
for (const file of [
  "tokens.css",
  "fonts.css",
  "components.css",
  "theme.css",
  "mole-character.css",
]) {
  fs.copyFileSync(path.join(src, file), path.join(dist, file));
}
