import tseslint from "@electron-toolkit/eslint-config-ts";
import react from "eslint-plugin-react";
import { createRequire } from "node:module";

// The prettier plugin is a dependency of @electron-toolkit/eslint-config-prettier (whose own
// config is still in the old eslintrc format), so it is resolved from there.
const requireFromPrettierConfig = createRequire(
  createRequire(import.meta.url).resolve("@electron-toolkit/eslint-config-prettier")
);
const prettierRecommended = requireFromPrettierConfig("eslint-plugin-prettier/recommended");

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "dist/**",
      "out/**",
      "build/**",
      "resources/**",
      "test-results/**",
      "analysis-import/**",
      "packages/**",
      // merged projects with their own tooling: rekordbox/ (C++/Python, node/ addon), song-request/
      // (CommonJS server, web/ has its own eslint + prettier config: pnpm --filter song-request-web lint)
      "rekordbox/**",
      "song-request/**",
      "firmware/**",
      "**/.venv/**",
      "**/*.tsbuildinfo"
    ]
  },
  ...tseslint.configs.recommended,
  react.configs.flat.recommended,
  react.configs.flat["jsx-runtime"],
  { settings: { react: { version: "detect" } } },
  prettierRecommended,
  {
    rules: {
      "prettier/prettier": "warn",
      "@typescript-eslint/explicit-function-return-type": "off",
      // `let { pos, dir } = …` where only one of them changes later stays one statement
      "prefer-const": ["error", { destructuring: "all" }],
      // values left out on purpose are named with a leading underscore (`{ a: _a, ...rest }`)
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          ignoreRestSiblings: true
        }
      ]
    }
  },
  {
    // native addons and optional modules are loaded with require() at run time
    files: ["src/backend/**/*.ts"],
    rules: { "@typescript-eslint/no-require-imports": "off" }
  }
);
