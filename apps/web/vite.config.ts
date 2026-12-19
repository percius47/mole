import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const mole = "http://127.0.0.1:4318";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: mole, changeOrigin: true },
      "/v1": { target: mole, changeOrigin: true },
      "/health": { target: mole, changeOrigin: true },
      "/healthz": { target: mole, changeOrigin: true },
      "/readyz": { target: mole, changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
