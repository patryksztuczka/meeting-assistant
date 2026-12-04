import { defineConfig } from "vite-plus";

import packageJson from "./package.json" with { type: "json" };

const RUNTIME_DEPENDENCIES = ["playwright"] as const;

const imagePackageJson = {
  name: "meeting-assistant-bot",
  private: true,
  type: "module",
  dependencies: Object.fromEntries(
    RUNTIME_DEPENDENCIES.map((name) => [name, packageJson.dependencies[name]]),
  ),
};

export default defineConfig({
  ssr: {
    target: "node",
    noExternal: true,
    external: [...RUNTIME_DEPENDENCIES],
  },
  build: {
    ssr: "src/main.ts",
    outDir: "dist",
    target: "node26",
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      output: { entryFileNames: "main.mjs", codeSplitting: false },
    },
  },
  plugins: [
    {
      name: "meeting-assistant-bot-image-package",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "package.json",
          source: `${JSON.stringify(imagePackageJson, null, 2)}\n`,
        });
      },
    },
  ],
  test: {
    retry: 0,
    allowOnly: !process.env["CI"],
    passWithNoTests: false,
    fsModuleCachePath: "node_modules/.vitest-cache",
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.ts"],
          exclude: ["src/**/*.integration.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["src/**/*.integration.test.ts"],
          hookTimeout: 900_000,
          testTimeout: 300_000,
        },
      },
    ],
  },
});
