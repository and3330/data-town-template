import { defineConfig } from "vite";
import { resolve } from "node:path";

// 兩個頁面：小鎮（index.html）和中央知識庫大樓（kb-admin.html）
export default defineConfig({
  envPrefix: "VITE_",
  build: { rollupOptions: { input: { town: resolve(__dirname, "index.html"), kbAdmin: resolve(__dirname, "kb-admin.html") } } },
});
