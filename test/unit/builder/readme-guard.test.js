// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { README_LEFT, readmeIsOurs, signedReadme } from '../../../src/builder/readme-guard.js';
import { useTempDir } from '../../helpers/tmp.js';

test('a README that AutoForge wrote is recognised, also after its own note; one that a person changed is theirs', (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'README.md');
  assert.equal(readmeIsOurs(dir), true, 'no README: it may be written');

  const ours = signedReadme('# Shop\n\n**Built and verified by AutoForge.**\n\nHow to run it …\n');
  fs.writeFileSync(file, ours);
  assert.equal(readmeIsOurs(dir), true);
  assert.match(ours, /\n<!-- written by AutoForge: [0-9a-f]{64} -->\n$/);
  assert.equal(signedReadme(ours), ours, 'signing twice changes nothing');

  // The note that AutoForge itself puts in when a step came in after the file was written.
  const [first, ...rest] = ours.split('\n');
  fs.writeFileSync(file, [first, '', '> **Not up to date.** F2 Orders was added after this was written.', ...rest].join('\n'));
  assert.equal(readmeIsOurs(dir), true);

  // A person adds how the site is deployed, or writes a README of their own.
  for (const theirs of [`${ours}\n## How we deploy\n\nOn Fridays.\n`, ours.replace('How to run it', 'How WE run it'), '# My own notes\n', '']) {
    fs.writeFileSync(file, theirs);
    assert.equal(readmeIsOurs(dir), false, JSON.stringify(theirs.slice(0, 40)));
  }
  // A README of an older AutoForge has no line to recognise it by: it is left alone rather than guessed.
  fs.writeFileSync(file, '# Shop\n\n**Built and verified by AutoForge.**\n');
  assert.equal(readmeIsOurs(dir), false);
  assert.match(README_LEFT, /left it as it is/);
});
