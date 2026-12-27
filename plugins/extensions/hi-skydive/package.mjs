import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const out = 'dist/npm';
await rm(out, { recursive: true, force: true });
const { name, version, type, hhPlugin } = JSON.parse(await readFile('package.json', 'utf8'));
async function copy(path) {
  const target = join(out, path);
  await mkdir(join(target, '..'), { recursive: true });
  await copyFile(path, target);
}
for (const file of await readdir('src'))
  if (file.endsWith('.ts')) await copy('dist/' + file.slice(0, -3) + '.js');
hhPlugin.ui.files = [];
for (const path of ['index.js', 'style.css']) {
  await copy('ui/' + path);
  hhPlugin.ui.files.push({
    path,
    sha256: createHash('sha256')
      .update(await readFile('ui/' + path))
      .digest('hex'),
  });
}
// A hot-loaded package can consume host resources but never initiate a source build.
await writeFile(join(out, 'dist/workspace.js'), 'export const builder = undefined;\n');
await copy('README.md');
await copy('README.zh-CN.md');
await writeFile(
  join(out, 'package.json'),
  JSON.stringify({ name, version, type, hhPlugin }, null, 2) + '\n',
);
