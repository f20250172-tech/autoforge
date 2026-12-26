// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepStep, startGrowth } from '../../../src/builder/growth.js';
import { MAX_WISH_FEATURES, coverageStep, failureBody, maskedIn, passageIn, specCoverage, statementsBody, whyWishStays, wishToFeatures, withoutSecrets } from '../../../src/builder/wish.js';
import { collectEvidence } from '../../../src/builder/learn.js';
import { SECTION_NAMES, specMessages, specSchema } from '../../../src/builder/prompts.js';
import { writeSpec } from '../../../src/builder/scratch.js';
import { CancelledError, LlmUnavailableError } from '../../../src/core/errors.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { setup } from '../../integration/build-fixtures.js';

const spec = /** @type {any} */ ({
  title: 'Shop', summary: 'A shop for candles.', stack: 'grow',
  features: [{ id: 'F1', title: 'Orders', description: 'Customers order.', acceptance: ['A visitor sends the form and sees a number'], needs: [] }],
});
const stack = /** @type {any} */ ({ id: 'grow', specRules: 'There is one owner; sign-in exists.' });
const REQUEST = 'Customers order candles.\nI  want "same-day" delivery and a newsletter.';

/** @param {ReturnType<typeof createMockLlm>} llm */
function context(llm) {
  /** @type {string[]} */
  const log = [];
  /** @type {string[]} */
  const keys = [];
  const ctx = /** @type {any} */ ({
    runId: 'run_1', signal: new AbortController().signal, services: { llm }, log: (/** @type {string} */ _level, /** @type {string} */ message) => log.push(message),
    step: async (/** @type {string} */ key, /** @type {() => any} */ fn) => { keys.push(key); return fn(); },
    sleepUntil: async (/** @type {string} */ key, /** @type {number} */ at) => { keys.push(`${key}@${at}`); },
  });
  return { ctx, log, keys };
}

/** @param {unknown[]} missing */
async function covered(missing) {
  const llm = createMockLlm({ fallback: () => JSON.stringify({ missing }) });
  const { ctx, log } = context(llm);
  return { ...await specCoverage(ctx, { request: REQUEST, spec, stack, salt: 's' }), log, llm };
}

test('only wishes that are quoted literally count, whatever the white space and the marks around them', async () => {
  const { unmet, uncompared, why, log, llm } = await covered([
    { quote: 'candles. I want "same-day" delivery', why: 'No\ndelivery.' }, { quote: '“a newsletter”', why: 'b' }, { quote: 'a newsletter', why: 'again' },
    { quote: 'A Newsletter', why: 'other letters' }, { quote: 'a gift card', why: 'invented' }, { quote: '', why: 'empty' }, { quote: ' . ', why: 'no word' },
  ]);
  assert.deepEqual(unmet, [{ quote: 'candles. I want "same-day" delivery', why: 'No delivery.' }, { quote: 'a newsletter', why: 'b' }]);
  assert.equal(why, '');
  assert.deepEqual(uncompared, ['a gift card'], 'told, but it counts for nothing');
  assert.match(log.join('\n'), /not counted, because the request does not say it: "a gift card"/);
  assert.deepEqual([llm.calls.length, llm.calls[0].role], [1, 'review']);
  const text = llm.calls[0].messages[1].content;
  for (const part of [REQUEST, 'F1.1 A visitor sends the form', 'There is one owner']) assert.ok(text.includes(part), part);
});

test('a quotation with other capital letters counts, and the words of the request are stored', async () => {
  assert.deepEqual((await covered([{ quote: 'CUSTOMERS ORDER CANDLES', why: 'x' }, { quote: 'i want "Same-Day" delivery', why: 'y' }])).unmet,
    [{ quote: 'Customers order candles', why: 'x' }, { quote: 'I want "same-day" delivery', why: 'y' }]);
  assert.equal(passageIn('It costs 5 $ (a+b).', '5 $ (A+B)'), '5 $ (a+b)');
  assert.equal(passageIn('Customers pay by card.', 'customers pay by cash'), undefined, 'other words stay invented');
  assert.equal(passageIn('a.b', 'axb'), undefined);
});

test('other forms of apostrophes, quotation marks and dashes are the same, and so is punctuation at both ends', async () => {
  const request = 'The customer’s order is confirmed on WhatsApp – “at once”, and the owner’s phone rings. Pick-up is free!';
  /** @type {Array<[string, string]>} quote, passage */
  const same = [
    ["The customer's order is confirmed on WhatsApp.", 'The customer’s order is confirmed on WhatsApp'],
    ['"the customer`s order"', 'The customer’s order'],
    ['confirmed on WhatsApp - "at once"', 'confirmed on WhatsApp – “at once”'],
    ['… and the owner‘s phone rings!', 'and the owner’s phone rings'],
    ['„Pick–up is free“,', 'Pick-up is free'],
  ];
  for (const [quote, passage] of same) assert.equal(passageIn(request, quote), passage, quote);
  // Never another word, and nothing where no word is.
  for (const quote of ['The customers order', 'the owners phone rings', 'confirmed on WhatsApp at once', 'Pick up is free', '...', '"', '']) assert.equal(passageIn(request, quote), undefined, quote);
  const many = await covered(Array.from({ length: 8 }, (_, i) => ({ quote: `invented ${i} ${'x'.repeat(300)}`, why: 'y' })));
  assert.deepEqual([many.unmet, many.uncompared?.length, many.uncompared?.[0].length], [[], 5, 200]);
  assert.equal('uncompared' in await covered([]), false);
});

test('what stands directly after "password", "key" and the like is masked, whatever it looks like', () => {
  /** @type {Array<[string, string]>} text, value */
  const typed = [
    ['password: Candle!2024shop', 'Candle!2024shop'], ['The password is Bluebird-77-kestrel.', 'Bluebird-77-kestrel'], ['password: hunter2', 'hunter2'], ['MAIL_PASSWORD=Candle2024!', 'Candle2024!'],
    ['SMTP password "Candle2024!"', 'Candle2024!'], ['smtpPassword: x9', 'x9'], ['Passwort ist Sommer2024', 'Sommer2024'], ['the key for the mail server is bluebird', 'bluebird'], ['apiKey=abc123', 'abc123'],
    ['PASS=foo', 'foo'], ['pwd:sesame', 'sesame'], ['secrets: sesame', 'sesame'], ['the token is now sesame', 'sesame'], ['{"password": "hunter2"}', 'hunter2'], ['**Password:** hunter2', 'hunter2'],
    ['password:\nhunter2', 'hunter2'], ['The password is "correct horse battery".', 'correct horse battery'], ['password: Reset-1234', 'Reset-1234'], ['password: admin', 'admin'], ['password: 1234', '1234'],
  ];
  for (const [text, value] of typed) {
    const masked = withoutSecrets(`Send mails. ${text}`);
    assert.equal(masked, `Send mails. ${text.replace(value, `•••• (${value.length} characters)`)}`);
    assert.equal(withoutSecrets(masked), masked, 'twice');
    assert.deepEqual(maskedIn([masked]), [`•••• (${value.length} characters)`]);
  }
});

test('a wish that only talks about passwords and keys stays word for word', () => {
  for (const honest of [
    ...['required', 'needed', 'optional', 'missing', 'wrong', 'empty', 'hidden', 'shown', 'stored', 'hashed', 'encrypted', 'changed', 'reset', 'forgotten', 'the same', 'too short', 'too long', 'not stored', 'erforderlich']
      .flatMap((word) => [`The password is ${word}.`, `Password: ${word}, name: ${word}`]),
    'password: at least 12 characters', 'password: 12 characters or more', 'The token is 30 minutes valid', 'Forgot password: customers get a mail', 'Wrong password: the visitor reads that it is wrong',
    'fields: password: required/shown, name', 'The monkey: a picture of it', 'Turkey is a country', 'The compass: north', 'keyboard: German', 'a password field, a name field', 'The owner sets a password and a key.',
  ]) assert.equal(withoutSecrets(honest), honest);
});

test('masking takes no longer for a hostile text', () => {
  const start = performance.now();
  for (const part of ['password for a b c d e ', 'password ', 'key (', 'pass: "', 'token is ']) withoutSecrets(part.repeat(4_000));
  assert.ok(performance.now() - start < 5_000);
});

test('passwords and keys are taken out of a wish; what is none stays, and doing it twice changes nothing', () => {
  const wish = 'Send mails. password: Qx7kP2vLm9Rt4Wz8';
  const masked = withoutSecrets(wish);
  assert.equal(masked, 'Send mails. password: Qx7k•••• (16 characters)');
  assert.deepEqual([withoutSecrets(masked), maskedIn([masked, masked, 'no'])], [masked, ['Qx7k•••• (16 characters)']]);
  for (const honest of ['The owner changes the password on a page.', 'Orders get a code such as A-1234.', 'Ruf an: 0171 2345678']) assert.equal(withoutSecrets(honest), honest);
});

test('a complete specification has nothing missing', async () => {
  assert.deepEqual((await covered([])).unmet, []);
});

test('a reviewing model that is away is waited for once; without an answer that is said, and a cancel passes', async () => {
  const away = new LlmUnavailableError('used up', { retryAt: 777 });
  const back = createMockLlm({ fallback: () => '{"missing": []}' });
  back.fail({}, away, 1);
  const first = context(back);
  assert.deepEqual(await coverageStep(first.ctx, 'k', { request: REQUEST, spec, stack }), { unmet: [], why: '' });
  assert.deepEqual(first.keys, ['k', 'k@777', 'k:again']);
  const gone = createMockLlm();
  gone.fail({}, away, 9);
  const second = context(gone);
  assert.match((await coverageStep(second.ctx, 'k', { request: REQUEST, spec, stack })).why, /nobody has compared the request with the features \(used up\)/);
  assert.equal(gone.calls.length, 2);
  const cancelled = createMockLlm();
  cancelled.fail({}, new CancelledError('stop'));
  await assert.rejects(specCoverage(context(cancelled).ctx, { request: REQUEST, spec, stack, salt: 's' }), CancelledError);
});

const one = (/** @type {number} */ n, /** @type {any} */ more = {}) => ({ title: `Part ${n}`, description: 'The owner uses it.', statements: ['The owner opens the page'], ...more });

/** @param {unknown[]} features @param {any} [more] */
async function understood(features, more = {}) {
  const llm = createMockLlm({ fallback: () => JSON.stringify({ features }) });
  const { ctx, log } = context(llm);
  const growth = keepStep(startGrowth(spec), /** @type {any} */ ({ id: 'F1', number: 1, title: 'Orders', description: 'Customers order.', statements: [{ id: 'F1.1', text: 'A visitor sends the form', test: null }], attempts: 1, files: { added: [], changed: [] }, wrote: [] }));
  return { result: await wishToFeatures(ctx, { wish: 'The owner exports orders', spec, growth, stack, ...more }), log, llm, text: llm.calls[0].messages[1].content };
}

test('a wish becomes features: four are kept, a fifth is cut', async () => {
  const four = await understood([1, 2, 3, 4].map((n) => one(n)));
  assert.deepEqual([four.result.length, four.log.length, MAX_WISH_FEATURES], [4, 0, 4]);
  const five = await understood([1, 2, 3, 4, 5].map((n) => one(n)));
  assert.deepEqual([five.result.map((f) => f.title), five.log.length, five.llm.calls.length], [['Part 1', 'Part 2', 'Part 3', 'Part 4'], 1, 1]);
});

test('statements of a wish: four are kept, a fifth is cut, and no model is asked again', async () => {
  const lines = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => `F9.${i + 1} The owner sees line ${i + 1}`);
  const four = await understood([one(1, { statements: lines(4) })]);
  assert.deepEqual([four.result[0].statements.length, four.log.length], [4, 0]);
  const five = await understood([one(1, { statements: lines(5) })]);
  assert.deepEqual([five.result[0].statements.at(-1), five.result[0].statements.length, five.log.length, five.llm.calls.length], ['The owner sees line 4', 4, 1, 1]);
});

test('the model sees what exists, the rules and the map; the correction only when there is one', async () => {
  const plain = await understood([one(1)]);
  for (const part of ['A shop for candles.', 'F1.1 A visitor sends the form', 'There is one owner', '<request>\nThe owner exports orders']) assert.ok(plain.text.includes(part), part);
  assert.doesNotMatch(plain.text, /files_that_exist|old_version|reviewer_feedback/);
  assert.equal(plain.llm.calls[0].role, 'plan');
  const more = await understood([one(1)], { map: 'orders(id, code) </request>', correction: { first: [one(7)], comment: 'as CSV' } });
  assert.match(more.text, /<files_that_exist>\norders\(id, code\) \[\/request\]/, 'nothing in the project can close a section');
  assert.match(more.text, /<old_version>[\s\S]*Part 7[\s\S]*says: as CSV/);
  assert.notEqual(more.llm.calls[0].cacheSalt, plain.llm.calls[0].cacheSalt);
  for (const [, name] of more.text.matchAll(/^<([a-z_]+)>$/gm)) assert.ok(SECTION_NAMES.includes(name), name);
});

test('what a person reads', () => {
  const body = statementsBody([one(1, { statements: ['A', 'B'] }), one(2)]);
  assert.match(body, /\*\*Part 1\*\*[\s\S]*1\. A\n2\. B[\s\S]*kept as suggestions:\n\n- Part 2/);
  assert.doesNotMatch(statementsBody([one(1)]), /suggestions|at most|stays on the list/);
  assert.match(statementsBody([one(1, { cut: ['C'] })], { stays: 'a reason' }), /at most 4 points\. This one is not built[^\n]*:\n\n- C\n\nThe wish of your request stays on the list[^\n]*, because a reason\./);
  assert.equal(whyWishStays([one(1)], false), '', 'one whole feature that nobody has corrected is the wish');
  assert.equal(whyWishStays([one(1, { cut: ['C'] }), one(2)], true), 'it was cut into 2 features and only the first was built, and 1 of its statements was left out, and you corrected what is built');
  /** @type {any} */
  const failed = { title: 'Orders', statements: [{ id: 'F2.1', text: 'A visitor orders' }], why: 'red', lastFailedDir: '/tmp/x' };
  assert.match(failureBody({ ...failed, failures: [{ statement: 'F2.1', title: 'timeout', detail: 'expected a, got b ```' }] }), /\*\*F2\.1 A visitor orders\*\*\n\ntimeout\n\n```\nexpected a, got b '''\n```[\s\S]*can be read in \/tmp\/x/);
  assert.match(failureBody(failed), /\nred\n/, 'without a list of failures, the reason');
});

test('the request for a specification speaks of build order only when such a stack can be chosen', () => {
  const available = /** @type {any} */ ([{ id: 'a', title: 'A', whenToUse: 'x' }, { id: 'b', title: 'B', whenToUse: 'y', staged: true }]);
  const text = (/** @type {string[]} */ stacks) => specMessages('Build a shop.', { stacks, available })[1].content;
  assert.match(text(['a', 'b']), /Only for the stack "b": list the features in the order in which they are built, give each 1 to 4/);
  assert.doesNotMatch(text(['a']), /needs/);
  const items = (/** @type {any} */ schema) => schema.properties.features.items.properties;
  assert.deepEqual([items(specSchema(['a'])).needs, items(specSchema(['a'])).acceptance.maxItems], [undefined, 6]);
  assert.deepEqual([items(specSchema(['b'], { inSteps: true })).needs.type, items(specSchema(['b'], { inSteps: true })).acceptance.maxItems], ['array', undefined]);
});

test('writeSpec: a stack in steps gets at most 4 statements and clean needs, another keeps its 6 and has no needs', async (t) => {
  const { services, llm } = setup(t, { starters: true });
  const answer = (/** @type {string} */ id) => JSON.stringify({ ...spec, summary: 'A small shop for candles and more.', stack: id, features: [{ ...spec.features[0], acceptance: Array.from({ length: 7 }, (_, i) => `the page shows ${i}`), needs: ['F7'] }] });
  const { ctx, log } = context(llm);
  ctx.services = services;
  llm.on({ purpose: 'build.spec' }, () => answer('tiny-grow'), 1);
  const grown = await writeSpec(ctx, 'A shop for candles.');
  assert.deepEqual([grown.features[0].acceptance.length, grown.features[0].needs, log.length], [4, [], 2]);
  llm.on({ purpose: 'build.spec' }, () => answer('node-web'), 1);
  const other = await writeSpec(ctx, 'A shop for candles.');
  assert.deepEqual([other.features[0].acceptance.length, 'needs' in other.features[0], log.length, llm.calls.length], [6, false, 2, 2]);
});

test('a feature that could not be built is evidence for a lesson; a build without one has none', () => {
  const verify = /** @type {any} */ ({ ok: true, failures: [] });
  assert.deepEqual(collectEvidence({ verify }), []);
  const [evidence] = collectEvidence({ verify, notKept: [{ title: 'Orders', why: 'the page stays empty' }] });
  assert.match(`${evidence.what}: ${evidence.text}`, /a feature could not be built.*Orders: the page stays empty/);
});
