import tsPlugin from "@typescript-eslint/eslint-plugin"
import tsParser from "@typescript-eslint/parser"
import securityPlugin from "eslint-plugin-security"

const securityChecks = [
  "detect-buffer-noassert",
  "detect-child-process",
  "detect-disable-mustache-escape",
  "detect-eval-with-expression",
  "detect-no-csrf-before-method-override",
  "detect-non-literal-fs-filename",
  "detect-non-literal-regexp",
  "detect-object-injection",
  "detect-possible-timing-attacks",
  "detect-pseudoRandomBytes",
  "detect-unsafe-regex",
]

const securityRules = Object.fromEntries(securityChecks.map((check) => [`security/${check}`, "warn"]))

const extensionSourceRules = {
  eqeqeq: "warn",
  "no-throw-literal": "warn",
  "@typescript-eslint/naming-convention": ["warn", { selector: "import", format: ["camelCase", "PascalCase"] }],
}

export default [
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: "module",
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
      security: securityPlugin,
    },
    rules: { ...extensionSourceRules, ...securityRules },
  },
]
