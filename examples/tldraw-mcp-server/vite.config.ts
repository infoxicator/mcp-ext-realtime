import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    emptyOutDir: false,
    modulePreload: false,
    rollupOptions: { input: process.env.INPUT ?? "mcp-app.html" },
  },
});
