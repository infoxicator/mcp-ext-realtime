import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

const INPUT = process.env.INPUT || "mcp-app.html";

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    modulePreload: false,
    outDir: "dist",
    emptyOutDir: false,
    rollupOptions: {
      input: INPUT,
    },
  },
});
