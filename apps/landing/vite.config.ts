import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = path.dirname(fileURLToPath(import.meta.url));
const ds = path.resolve(root, "../../packages/design-system/src");

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@mole/design-system/fonts.css": path.resolve(ds, "fonts.css"),
      "@mole/design-system/tokens.css": path.resolve(ds, "tokens.css"),
      "@mole/design-system/components.css": path.resolve(ds, "components.css"),
      "@mole/design-system": path.resolve(ds, "index.ts"),
    },
  },
  server: {
    port: 5174,
    host: "127.0.0.1",
    fs: {
      allow: [path.resolve(root, "../..")],
    },
  },
  preview: {
    port: 4174,
    host: "127.0.0.1",
  },
});
