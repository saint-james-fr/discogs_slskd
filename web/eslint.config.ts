import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { defineConfig } from "eslint/config";
import vue from "eslint-plugin-vue";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  { ignores: ["dist/**", "public/sw.js", "src/shared/ipc/bindings.ts", "*.config.mjs"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...vue.configs["flat/recommended"],
  {
    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [".vue"],
        parser: tseslint.parser,
      },
    },
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "TSEnumDeclaration", message: "No enum: use an `as const` map." },
        {
          selector: "Property[key.name='refetchInterval']",
          message: "No polling: the backend sends notices.",
        },
      ],
      "@typescript-eslint/consistent-type-definitions": ["error", "type"],
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: true },
      ],
      "no-restricted-globals": [
        "error",
        { name: "setInterval", message: "No polling: the backend sends notices." },
      ],
      "no-restricted-properties": [
        "error",
        { object: "window", property: "setInterval", message: "No polling: the backend sends notices." },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@tauri-apps/api", "@tauri-apps/api/*", "@tauri-apps/plugin-*"],
              message: "Only src/shared/ipc talks to Tauri.",
            },
            {
              group: ["**/shared/ipc/bindings", "**/shared/ipc/bindings.ts"],
              message: "Use the src/shared/ipc wrapper, not the generated bindings.",
            },
          ],
        },
      ],
      "vue/block-lang": ["error", { script: { lang: "ts" } }],
      "vue/define-macros-order": "error",
      "vue/no-unused-refs": "error",
      "vue/require-explicit-emits": "error",
      "vue/no-mutating-props": "error",
      // Typed optional props mean "absent"; a default would only restate `undefined`.
      "vue/require-default-prop": "off",
    },
  },
  {
    files: ["src/shared/ipc/**"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    // Repeats the Tauri rules above: a later block replaces the rule's options rather than adding to them.
    files: ["src/features/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@tauri-apps/api", "@tauri-apps/api/*", "@tauri-apps/plugin-*"],
              message: "Only src/shared/ipc talks to Tauri.",
            },
            {
              group: ["**/shared/ipc/bindings", "**/shared/ipc/bindings.ts"],
              message: "Use the src/shared/ipc wrapper, not the generated bindings.",
            },
            {
              group: ["@/features/**", "../*"],
              message: "A feature never imports another feature: move what they share to shared/ or app/.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.test.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "setInterval", message: "No real timers in tests." },
        { name: "setTimeout", message: "No real timers in tests: use vi.useFakeTimers()." },
      ],
    },
  },
  {
    files: ["*.config.ts"],
    languageOptions: { globals: globals.node },
  },
  prettier,
);
