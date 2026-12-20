import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

const INPUT = process.env.INPUT || "index.html";
const isSandbox = INPUT === "sandbox.html";

export default defineConfig({
  plugins: [react(), ...(isSandbox ? [viteSingleFile()] : [])],
  build: {
    outDir: "dist",
    emptyOutDir: false,
    rollupOptions: {
      input: INPUT,
    },
  },
});
