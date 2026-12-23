import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Job } from './bench.js';

it('reads the orgs whole while a stand-in writes them', async () => {
  const j = new Job();
  const world = fileURLToPath(new URL('bin/world.js', import.meta.url));
  const writes = `
    import { writeWorld } from ${JSON.stringify(world)};
    for (let i = 0; i < 3000; i += 1) writeWorld({ sessions: {}, orgs: Array(200).fill(i) });
  `;
  const writer = spawn(process.execPath, ['--input-type=module', '--eval', writes], {
    env: { WORLD: j.env.WORLD },
  });
  let done = false;
  const ended = new Promise((resolve) => writer.on('close', resolve)).then((code) => {
    done = true;
    return code;
  });
  try {
    while (!done) {
      for (let i = 0; i < 50; i += 1) j.world();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(await ended, 0);
    assert.equal(j.world().orgs.length, 200);
  } finally {
    writer.kill();
    j.remove();
  }
});
