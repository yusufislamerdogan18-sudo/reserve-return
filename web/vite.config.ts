import { defineConfig } from "vite";

export default defineConfig({
  base: "./", // works from any folder of a static host
  build: { outDir: "../dist", emptyOutDir: true },
  server: { fs: { allow: [".."] } }, // the page imports ../src/core
});
