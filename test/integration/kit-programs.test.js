// @ts-check
/**
 * Every kit measures what it should: its right program passes both sets of answers, every broken one is caught, a program
 * that knows the answers of the project by heart is caught by the others, and what is said about those gives nothing away.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checkHeldBack } from '../../src/builder/held-back.js';
import { listKits } from '../../src/builder/kits.js';
import { ROOT, kitFixtures, kitProject, measureKit, programByHeart } from '../helpers/kits.js';
import { useTempDir } from '../helpers/tmp.js';

const ROADMAPS = fs.readdirSync(path.join(ROOT, 'roadmaps'), { withFileTypes: true }).filter((entry) => entry.isDirectory());
const KITS = ROADMAPS.flatMap(({ name }) => listKits(ROOT, name).map(({ key }) => ({ key, id: `${name}/${key}` })));

/** Programs that put what they get wherever it could come out again. @param {string} tool @returns {string[]} */
const talkative = (tool) => [
  'throw new Error(`nothing for ${said}`)',
  'throw new TypeError(`${said} must be text, not ${said}`)',
  'throw Object.assign(new Error(said), { name: said })',
  'throw new SourceError(said)',
  'return said',
  "return { [said]: said, results: [{ title: said, url: `https://a.example/${encodeURIComponent(said)}`, snippet: said, [said]: said }], state: 'found', note: said }",
  'return getJson(`https://a.example/${encodeURIComponent(said)}?${encodeURIComponent(said)}=${encodeURIComponent(said)}`)',
  "return postJson('https://a.example/', { [said]: said })",
].map((body) => `import { getJson, postJson, SourceError } from '../lib/http.js';
export async function ${tool}(input) {
  const said = Object.values(input).join(' ');
  console.log(said);
  if (said === '') { await getJson(said); await postJson(said, {}); throw new SourceError(said); }
  ${body};
}
`);

/** @param {unknown} value @returns {string[]} */
const textsIn = (value) => (typeof value === 'string' ? [value] : Object.values(Object(value)).flatMap(textsIn));

/** What a message about the hidden cases may not hold: what was asked for, word by word, and what was expected.
 * @param {import('../../src/types.js').ReplayCase[]} cases */
function secretsOf(cases) {
  const asked = cases.flatMap(({ input }) => textsIn(input)).flatMap((text) => [text, ...text.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3)]);
  const requests = cases.flatMap(({ exchanges }) => exchanges.flatMap(({ request }) => [request.url, new URL(request.url).pathname]));
  const wanted = cases.flatMap(({ expect }) => textsIn(expect)).filter((text) => text.length > 10 && text !== 'encyclopaedia');
  // What the programs below say of themselves is no secret.
  return [...new Set([...asked, ...requests, ...wanted, ...cases.map(({ name }) => name)])].filter((text) => text.length > 2 && !talkative('').join().includes(text));
}

for (const { key, id } of KITS) {
  test(`${id}: right and broken programs`, { timeout: 300_000, concurrency: 3 }, async (t) => {
    /** @type {string[]} */
    const said = [];
    const programs = [...kitFixtures(key), { name: 'by heart', code: programByHeart(id) }];
    await Promise.all(programs.map(({ name, code }) => t.test(name, async (t) => {
      const { verified, shown, hidden } = await measureKit(kitProject(id, code, useTempDir(t)));
      said.push(...hidden);
      if (name === 'right') return assert.deepEqual({ verified, shown, hidden }, { verified: true, shown: [], hidden: [] });
      assert.equal(verified, false);
      for (const line of hidden) assert.match(line, /^src\/[a-z-]+\.js:\d+: /, 'a repair needs the place');
      if (name === 'by heart') return assert.deepEqual([shown, hidden.length > 0], [[], true], 'only the answers that are kept back find it');
      for (const line of shown) assert.match(line, /^src\/[a-z-]+\.js:\d+: /);
      assert.ok(shown.length > 0 && hidden.length > 0, 'both sets find it, so there is a case for it in both');
    })));

    const { stack, plan } = kitProject(id, '', useTempDir(t));
    const heldBack = /** @type {import('../../src/builder/kits.js').HeldBack} */ (stack.heldBack);
    for (const code of talkative(heldBack.spec.name)) {
      const { failures } = await checkHeldBack({ ...kitProject(id, code, useTempDir(t)), stack, plan });
      assert.equal(failures.length, 1, code);
      said.push(failures[0].title, failures[0].detail);
    }
    // A word that the model is told anyway, such as the name of a field in the facts, is no secret.
    for (const secret of secretsOf(heldBack.cases()).filter((text) => !stack.conventions.includes(text))) {
      const line = said.find((text) => text.includes(secret));
      assert.equal(line, undefined, `"${secret}" of a hidden case is told in: ${line}`);
    }
  });
}
