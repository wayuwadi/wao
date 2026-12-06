import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  resolve: { dedupe: ["vue"] },
  clearScreen: false,
  server: {
    fs: {
      allow: [
        ".",
        "../wao-web/src",
        "../wao-web/public/brand",
        "../wao-web/node_modules",
      ],
    },
    host: "localhost",
    port: 1430,
    strictPort: true,
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: { target: ["chrome105", "safari14"] },
});
