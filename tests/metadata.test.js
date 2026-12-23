import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { declaredInputs } from './bench.js';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
const metadata = read('action.yml');
const readme = read('README.md');
const sources = readdirSync(new URL('../src', import.meta.url)).map((name) => read(`src/${name}`));

it('runs its end whatever the job came to', () => {
  assert.match(metadata, /\n {2}using: node24\n {2}main: src\/main\.js\n {2}post: src\/post\.js\n/);
  assert.match(metadata, /\n {2}post-if: always\(\)\n/);
});

it('has what the Marketplace asks of a listing: a name, a description, an icon and a color', () => {
  for (const line of [
    /^name: .+$/m,
    /^description: .+$/m,
    /^ {2}icon: box$/m,
    /^ {2}color: blue$/m,
  ]) {
    assert.match(metadata, line);
  }
});

it('reads each input it declares, and no other', () => {
  const code = sources.join('\n');
  const used = [...code.matchAll(/(?:nput|yesOrNo|orgName|version)\('([a-z-]+)'\)/g)];
  const files = [...code.matchAll(/fileOf\(\s*folder,\s*'([a-z-]+)'/g)];
  const names = new Set([...used, ...files].map((match) => match[1]));
  assert.deepEqual([...names].sort(), Object.keys(declaredInputs()).sort());
});

it('is described by the README, input by input, with its defaults', () => {
  const rows = [...readme.matchAll(/^\| `([a-z-]+)`\s*\| (?:`([^`]+)`|(required|none))\s*\|/gm)];
  const said = Object.fromEntries(rows.map(([, name, value]) => [name, value ?? '']));
  assert.deepEqual(said, declaredInputs());
  const required = [...metadata.matchAll(/\n {2}([a-z-]+):\n {4}.+\n {4}required: true$/gm)];
  assert.deepEqual(
    rows.filter(([, , , word]) => word === 'required').map(([, name]) => name),
    required.map(([, name]) => name),
  );
});

it('depends on no package', () => {
  const { dependencies, devDependencies } = JSON.parse(read('package.json'));
  assert.equal(dependencies ?? devDependencies, undefined);
  for (const source of sources) {
    for (const [, from] of source.matchAll(/from '([^']+)'/g))
      assert.match(from, /^(?:node:|\.\/)/);
  }
});

it('runs programs from a list of arguments, never through a shell', () => {
  const code = sources.join('\n');
  const imports = [...code.matchAll(/import (.+) from 'node:child_process'/g)];
  assert.deepEqual(
    imports.map((match) => match[1]),
    ['{ spawn }'],
  );
  assert.equal([...code.matchAll(/\bspawn\(/g)].length, 1);
  assert.doesNotMatch(code, /\bshell\b\s*:/);
});

it('uses the actions of its own workflows at a commit', () => {
  for (const name of ['test.yml', 'live.yml']) {
    for (const [, used] of read(`.github/workflows/${name}`).matchAll(/uses: (\S+)/g)) {
      assert.match(used, /^\.\/$|@[0-9a-f]{40}$/);
    }
  }
});
