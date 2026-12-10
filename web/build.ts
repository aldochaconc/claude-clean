// Bundles the page code in web/src/ into web/dist/app.js.
import { build } from 'esbuild';

await build({
  bundle: true,
  entryPoints: ['web/src/main.ts'],
  format: 'esm',
  logLevel: 'info',
  outfile: 'web/dist/app.js',
  target: 'es2023',
});
