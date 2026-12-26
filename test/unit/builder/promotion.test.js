// @ts-check
/** Moving a step into the project: what is undone when it cannot be finished, and what is never touched. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { finishPromotion, forgetBefore, keepBefore, putBack } from '../../../src/builder/steps/promotion.js';
import { copyPlace, digestTree } from '../../../src/builder/steps/workcopy.js';
import { useTempDir } from '../../helpers/tmp.js';

/** A step that adds `new.js` and changes `old.js`. @param {import('node:test').TestContext} t */
async function world(t) {
  const root = useTempDir(t);
  const paths = { home: path.join(root, 'data') };
  const project = { dir: path.join(root, 'shop'), slug: 'shop' };
  const place = copyPlace(paths, 'run_a', 's2.1');
  const put = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
  };
  put(project.dir, { 'src/old.js': 'old', 'src/other.js': 'other' });
  put(place.dir, { 'src/old.js': 'changed', 'src/other.js': 'other', 'src/new.js': 'new' });
  const step = { opened: await digestTree(project.dir), accepted: await digestTree(place.dir) };
  const pending = /** @type {any} */ ({ run: 'run_a', name: 's2.1', record: { id: 'F2', title: 'Orders', locks: {} }, judged: {}, wish: '', later: [], ...step });
  const read = () => Object.fromEntries(['old', 'other', 'new'].map((name) => path.join(project.dir, 'src', `${name}.js`)).filter((file) => fs.existsSync(file))
    .map((file) => [path.basename(file, '.js'), fs.readFileSync(file, 'utf8')]));
  await keepBefore(paths, project, step);
  return { paths, project, place, step, pending, read, put };
}
const BEFORE = { old: 'old', other: 'other' };
const AFTER = { old: 'changed', other: 'other', new: 'new' };

test('an interrupted promotion is completed from the copy, and undone when the copy is not what was checked', async (t) => {
  const w = await world(t);
  assert.equal((await finishPromotion(w.paths, w.project, w.pending)).kept, true);
  assert.deepEqual(w.read(), AFTER);
  assert.deepEqual([await putBack(w.paths, w.project, w.step), w.read()], [[], BEFORE]);

  w.put(w.project.dir, { 'src/old.js': 'changed' }); // moved in, then the process was killed
  w.put(w.place.dir, { 'src/new.js': 'somebody was here' });
  await keepBefore(w.paths, w.project, w.step); // repeated: what is kept already is not replaced by the new content
  assert.deepEqual([(await finishPromotion(w.paths, w.project, w.pending)).kept, w.read()], [false, BEFORE]);
});

test('what a person has changed since is neither overwritten nor removed', async (t) => {
  const w = await world(t);
  w.put(w.project.dir, { 'src/old.js': 'changed', 'src/new.js': 'edited by hand' });
  assert.deepEqual(await finishPromotion(w.paths, w.project, w.pending), { kept: false, commit: null, foreign: ['src/new.js'] });
  assert.deepEqual(w.read(), { old: 'old', other: 'other', new: 'edited by hand' });
});

test('when the state before is lost, it is said and nothing is called undone', async (t) => {
  const w = await world(t);
  w.put(w.project.dir, { 'src/old.js': 'changed' });
  await forgetBefore(w.paths, w.project.slug);
  await assert.rejects(putBack(w.paths, w.project, w.step), (/** @type {any} */ err) => err.code === 'E_PROMOTE' && /could not be put back: src\/old\.js/.test(err.message));
});
