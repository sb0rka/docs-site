// Nextra Layout removes `children` before validating props with Zod, while the
// schema still requires that field. Zod 4.4+ rejects the missing key
// ("expected nonoptional, received undefined → at children") and `next build`
// fails on /ru. Marking the field optional matches what Layout already does.
// The edit lives in node_modules, so postinstall reapplies it after install.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const schemaPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../node_modules/nextra-theme-docs/dist/schemas.js',
);

const needle = '  children: reactNode,\n  copyPageButton:';
const patched = `  // Layout strips children before Zod validation; Zod 4.4+ then fails the build.
  children: reactNode.optional(),
  copyPageButton:`;

if (!fs.existsSync(schemaPath)) {
  process.exit(0);
}

const source = fs.readFileSync(schemaPath, 'utf8');
if (source.includes(patched)) {
  process.exit(0);
}

if (!source.includes(needle)) {
  console.error('patch-nextra-zod: Layout children field not found, schema changed');
  process.exit(1);
}

fs.writeFileSync(schemaPath, source.replace(needle, patched));
console.log('patch-nextra-zod: Layout children is optional');
