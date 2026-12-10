import prettier from 'eslint-config-prettier';
import perfectionist from 'eslint-plugin-perfectionist';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['node_modules/', 'web/dist/'] },
  { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
  perfectionist.configs['recommended-natural'],
  prettier,
  // After Prettier, which turns it off: Prettier never breaks comments or
  // strings, so this rule is what keeps them within the print width too.
  { rules: { 'max-len': ['error', { code: 80 }] } },
);
