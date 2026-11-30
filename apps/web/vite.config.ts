import path from "node:path";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { defineConfig } from "vitest/config";
import { transformWithEsbuild, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// فایل‌های legacy در public کپی می‌شوند و توسط Vite باندل نمی‌شوند؛
// در build تولیدی همان فایل‌ها را با esbuild کم‌حجم می‌کنیم تا حجم انتقال کاهش یابد.
function minifyLegacyAssets(): Plugin {
  let outDir = "";
  return {
    name: "dara-minify-legacy-assets",
    apply: "build",
    configResolved(config) {
      outDir = path.isAbsolute(config.build.outDir)
        ? config.build.outDir
        : path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const legacyDir = path.join(outDir, "legacy");
      let entries: string[] = [];
      try {
        entries = (await readdir(legacyDir, { recursive: true })) as string[];
      } catch {
        return;
      }
      await Promise.all(
        entries
          .filter((file) => /\.(js|css)$/.test(file))
          .map(async (file) => {
            const full = path.join(legacyDir, file);
            const code = await readFile(full, "utf8");
            const result = await transformWithEsbuild(code, full, {
              loader: file.endsWith(".css") ? "css" : "js",
              minify: true,
              legalComments: "none",
              charset: "utf8",
              target: "es2020",
            });
            await writeFile(full, result.code);
          }),
      );
    },
  };
}

// تست‌ها در jsdom اجرا می‌شوند و درخواست‌های API در توسعه به سرور Express می‌روند.
export default defineConfig({
  plugins: [react(), minifyLegacyAssets()],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:3001",
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: "./src/test-setup.ts",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
