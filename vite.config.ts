import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: "client",
  plugins: [react()],
  publicDir: "public",
  resolve: {
    alias: {
      "@glide/cn": resolve(__dirname, "client/lib/cn.ts"),
      "@": resolve(__dirname, "client"),
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              test: /node_modules/,
              name: "vendor",
            },
          ],
        },
      },
    },
  },
});
