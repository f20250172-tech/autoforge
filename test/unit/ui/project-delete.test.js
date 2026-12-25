// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deletionOutcome, leftOutText } from '../../../ui/views/project.js';

test('the dashboard never says that files are gone while they are still there', () => {
  const left = deletionOutcome(true, { filesDeleted: false, message: 'Its files were NOT deleted: /old/shop' });
  assert.deepEqual(left, { filesLeft: true, text: 'Its files were NOT deleted: /old/shop' });
  assert.equal(deletionOutcome(true, {}).filesLeft, true, 'when in doubt they are still there');
  assert.deepEqual(deletionOutcome(true, { filesDeleted: true, message: 'Its files were deleted.' }), {
    filesLeft: false, text: 'The project was removed from the list. Its files were deleted.',
  });
  assert.deepEqual(deletionOutcome(false, { filesDeleted: false, message: 'Its files are still in /p/shop .' }), {
    filesLeft: false, text: 'The project was removed from the list. Its files are still in /p/shop .',
  });
});

test('the page names what a download leaves out', () => {
  assert.equal(leftOutText([]), '');
  assert.match(leftOutText(['conf/prod.env', 'shop.db']), /not in the ZIP.*: conf\/prod\.env, shop\.db\. The project needs its own settings file/);
  assert.doesNotMatch(leftOutText(['shop.db']), /settings file/);
});
