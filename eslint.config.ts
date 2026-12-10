import prettier from "eslint-config-prettier";
import perfectionist from "eslint-plugin-perfectionist";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  { ignores: ["node_modules/", "web/dist/"] },
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  perfectionist.configs["recommended-natural"],
  prettier,
);
