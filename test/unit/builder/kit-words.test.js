// @ts-check
/** The parts of the shared base that make texts fit: a query for a search with commands, a report without its users. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { withoutUsers } from '../../../roadmaps/deep-research/base/lib/mentions.js';
import { plainWords } from '../../../roadmaps/deep-research/base/lib/words.js';

test('plainWords: nothing that a search takes for a command or a filter, and every sign inside a word', () => {
  for (const [query, words] of [
    ['Memory leak', 'memory leak'], ['std::vector  crash AND -Wall & C++', 'std vector crash and wall c++'],
    ['repo:a/b is:open', 'repo a/b is open'], ['--force NOT working', 'force not working'],
    ['read_parquet: slow - why?', 'read_parquet slow why?'], ['node.js x-ray', 'node.js x-ray'],
    ['Größe\tändern', 'größe ändern'], ['日本語 ファイル', '日本語 ファイル'],
    [' & - : ', ''], ['', ''],
  ]) assert.equal(plainWords(query), words, query);
});

test('withoutUsers: no name of a person, and what only looks like one stays', () => {
  for (const [text, expected] of [
    ['Thanks @anna-b, and @Ben_2!', 'Thanks @user, and @user!'], ['(@anna)\n@ben', '(@user)\n@user'],
    ['cc @7up', 'cc @user'], ['mail a@b.example', 'mail a@b.example'],
    ['npm i @scope/package', 'npm i @scope/package'], ['object@0x0100 and @0x01ff', 'object@0x0100 and @0x01ff'],
    ['call `@Column() x` @anna', 'call `@Column() x` @user'],
    ['```java\n@Override\n```\n@anna', '```java\n@Override\n```\n@user'],
    ['~~~\n@Test\n~~~ @anna', '~~~\n@Test\n~~~ @user'], ['```\n@Test never closed', '```\n@Test never closed'],
    ['', ''],
  ]) assert.equal(withoutUsers(text), expected, text);
  for (const nothing of [null, undefined, 7, {}]) assert.equal(withoutUsers(nothing), '');
});

test('a report of any form is read once from the front to the back', { timeout: 20_000 }, () => {
  for (const part of ['@', '`', '```', '~~~\n', '@a', '`a\n', '@a/', '-', ': ', '``` `']) {
    const start = performance.now();
    withoutUsers(part.repeat(200_000));
    plainWords(part.repeat(200_000));
    assert.ok(performance.now() - start < 5_000, `${JSON.stringify(part)} took too long`);
  }
});
