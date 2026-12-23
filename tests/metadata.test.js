import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

it('opens on one whole workflow to copy, whose inputs exist and whose secrets the guide says how to make', () => {
  const [, path, workflow] = /`(\.github\/workflows\/[a-z-]+\.yml)`[^]*?```yaml\n([^]*?)```/.exec(
    readme,
  );
  assert.equal(path, '.github/workflows/scratch-org.yml');
  for (const line of ['on: pull_request', 'jobs:', '    runs-on: ubuntu-latest', '    steps:']) {
    assert.ok(`\n${workflow}`.includes(`\n${line}\n`), line);
  }
  const [, given] = /\n {8}with:\n((?: {10}.+\n)+)/.exec(workflow);
  const names = [...given.matchAll(/^ {10}(?:# )?([a-z-]+):/gm)].map(([, name]) => name);
  assert.ok(names.length > 3);
  for (const name of names) assert.ok(name in declaredInputs(), name);
  // The username too: the log shows the inputs of a step, those of a secret aside.
  assert.doesNotMatch(readme, /\$\{\{ vars\./);
  const secrets = [...workflow.matchAll(/\$\{\{ secrets\.(\w+) \}\}/g)].map(([, name]) => name);
  const explained = [...readme.matchAll(/^ +\| `(SF_\w+)` +\|/gm)].map(([, name]) => name);
  assert.deepEqual(secrets, explained);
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

it('looks for the key in its live run by the name of its file: npm documents what a key looks like', () => {
  const [, script] =
    /- name: The key is not on the runner\n(?: {8}#.+\n)? {8}run: \|\n((?: {10}.+\n)+)/.exec(
      read('.github/workflows/live.yml'),
    );
  const home = mkdtempSync(join(tmpdir(), 'live-'));
  const temp = join(home, 'temp');
  const look = () =>
    spawnSync('bash', ['-e', '-c', script], {
      env: { PATH: process.env.PATH, RUNNER_TEMP: temp, HOME: home },
      encoding: 'utf8',
    });
  try {
    const docs = join(temp, 'sf-1', 'node_modules', 'npm', 'docs');
    mkdirSync(docs, { recursive: true });
    writeFileSync(join(docs, 'config.md'), 'key="-----BEGIN PRIVATE KEY-----\\nXXXX"\n');
    assert.equal(look().status, 0, look().stdout);
    for (const folder of ['.sf', '.sfdx']) mkdirSync(join(home, folder));
    assert.equal(look().status, 0, look().stdout);

    mkdirSync(join(temp, 'hub-key-a1b2c3'));
    assert.equal(look().status, 1);
    assert.match(look().stdout, /hub-key-a1b2c3/);
    rmSync(join(temp, 'hub-key-a1b2c3'), { recursive: true });

    writeFileSync(join(home, '.sfdx', 'ci.json'), '{"key":"-----BEGIN RSA PRIVATE KEY-----"}');
    assert.equal(look().status, 1);
  } finally {
    rmSync(home, { recursive: true });
  }
});
