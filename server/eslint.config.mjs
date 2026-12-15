// ESLint: ловить реальні помилки (невизначені змінні, недосяжний код, помилки в промісах),
// а не стиль. Форматування не перевіряється — код не переписується заради лінтера.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "data/**", "public/**/vendor/**", "public/**/*.min.js"] },
  { linterOptions: { reportUnusedDisableDirectives: "off" } },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts", "prisma/**/*.ts"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
      "@typescript-eslint/no-empty-object-type": "off",
      "no-empty": ["warn", { allowEmptyCatch: true }],
      "no-control-regex": "off",
      "@typescript-eslint/no-unused-expressions": "warn",
    },
  },
  {
    // Інтерфейс CRM і сайт: звичайний JavaScript у браузері (без збирання).
    files: ["public/**/*.js"],
    extends: [js.configs.recommended],
    languageOptions: { sourceType: "script", ecmaVersion: 2022, globals: { ...globals.browser } },
    rules: {
      "no-unused-vars": ["warn", { args: "none", caughtErrors: "none" }],
      "no-empty": ["warn", { allowEmptyCatch: true }],
    },
  },
  {
    files: ["**/*.mjs", "**/*.cjs", "healthcheck.mjs"],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    // Стильові правила — лише попередження: існуючий код не переписуємо заради них.
    // no-misleading-character-class: емодзі в регулярках (\u{1F300}…, \u200D) навмисні.
    rules: {
      "no-useless-escape": "warn",
      "no-useless-assignment": "warn",
      "prefer-const": "warn",
      "no-irregular-whitespace": "warn",
      "no-misleading-character-class": "off",
      "no-redeclare": "warn",
    },
  },
);
