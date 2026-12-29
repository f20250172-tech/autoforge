// @ts-check
/**
 * Quotations from lists, facts and tables. Their parts are short and say little alone, so a wrong name over a real part
 * makes a wrong statement out of words that all stand on the page.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { quoteIn, readPage } from '../../../../src/research/measure/text.js';

const GAP = ' [...] ';
/** @param {string} page @param {string[][]} quotes the pieces of each @param {boolean} isReal */
function check(page, quotes, isReal) {
  const read = readPage(page);
  for (const pieces of quotes) {
    assert.equal(quoteIn(pieces.join(GAP), read), isReal, `${pieces.join(GAP)}\n--- on the page\n${page}`);
  }
}

const TITLE = 'Tolm Player 4';
const NEW = ['Windows 10 and all later versions', 'Linux with a kernel from 2019 on'];
const OLD = ['Windows 7 and all earlier versions', 'Phones and tablets of all makers'];
/** Two lists, each with a line that says what its points are. @type {Record<string, [string, string]>} */
const LABELS = {
  'a sentence': ['The following systems are supported:', 'These systems are no longer supported:'],
  'one word': ['Supported:', 'Not supported:'],
  'the end of a paragraph': [
    'Version 4 of the player has been ready since the first of May. The following\nsystems are supported:',
    'Some machines are too old for it, or nobody looks after them any more. These\nare no longer supported:',
  ],
  'a bold line': ['**Supported systems of version four**', '**Systems without any support now**'],
  'a paragraph of a law': ['(1) The following systems are supported:', '(2) These systems are no longer supported:'],
};
/** @type {Record<string, (points: string[]) => string>} */
const LISTS = {
  'points': (points) => points.map((text) => `* ${text}`).join('\n'),
  'numbers with empty lines': (points) => points.map((text, i) => `${i + 1}. ${text}`).join('\n\n'),
  'points inside of a point': (points) => points.map((text) => `   - ${text}`).join('\n'),
};

test('a line with a colon, or a bold one, is the label of the list below it and of no other', () => {
  for (const [first, second] of Object.values(LABELS)) {
    for (const listOf of Object.values(LISTS)) {
      const page = `# ${TITLE}\n\nIt is free of charge.\n\n${first}\n\n${listOf(NEW)}\n\n${second}\n\n${listOf(OLD)}\n`;
      const [label, other] = [first, second].map((text) => text.replace('\n', ' '));
      check(page, [
        [label, NEW[1]], [TITLE, label, NEW[0]], [label, ...NEW], [other, OLD[1]], [TITLE, other, OLD[0]],
        [label, NEW[1], other, OLD[1]], [TITLE, label, NEW[0], other, OLD[0]],
      ], true);
      check(page, [
        [label, OLD[0]], [label, OLD[1]], [TITLE, label, OLD[0]], [TITLE, label, NEW[1], OLD[1]],
        // The title stands over all of it, but the label behind the title does not.
        [`It is free of charge. ${label}`, OLD[1]], [`${TITLE} It is free of charge. ${label}`, OLD[0]],
      ], false);
    }
  }
});

test('the sentences in front of a label are not the label', () => {
  const page = 'The harbour was built in 1880. It has two parts:\n\n- the old basin\n- the long pier in the north\n\n'
    + 'It was closed for a year. These ships may not come in:\n\n- ships with more than two masts\n';
  check(page, [
    ['The harbour was built in 1880.', 'ships with more than two masts'],
    ['The harbour was built in 1880.', 'It has two parts:', 'the long pier in the north'],
  ], true);
  check(page, [['The harbour was built in 1880. It has two parts:', 'ships with more than two masts']], false);
});

test('a point of a list without a label may follow when the quotation shows that another part began', () => {
  const page = 'These birds nest on the cliff:\n\n- the black guillemot\n- the common tern\n\n'
    + 'Our guide saw other birds from the boat.\n\n- a white pelican on its way\n- a young swan and its mother\n';
  check(page, [
    ['These birds nest on the cliff:', 'Our guide saw other birds from the boat.', 'a young swan and its mother'],
  ], true);
  check(page, [['These birds nest on the cliff:', 'a young swan and its mother']], false);
});

test('a bold line stands over the sentences below it like a heading, but a bold sentence does not', () => {
  const page = '# The ferry\n\n**Is the ferry free of charge?**\n\nOnly for children under six years.\n\n'
    + '**May I take my bicycle along?**\n\nYes, that is always possible.\n\n**It leaves from the old pier.**\n\n'
    + 'In winter it does not leave at all.\n';
  check(page, [
    ['**May I take my bicycle along?**', 'Yes, that is always possible.'],
    ['Is the ferry free of charge?', 'Only for children under six years.'],
    ['It leaves from the old pier.', 'In winter it does not leave at all.'],
  ], true);
  check(page, [
    ['**Is the ferry free of charge?**', 'Yes, that is always possible.'],
    ['The ferry', 'Is the ferry free of charge?', 'Yes, that is always possible.'],
  ], false);
});

test('a wrapped point ends with its last line, so its "not" is not left out', () => {
  const page = '# Tolmin\n\n- This medicine is safe for grown-up people. Take it only when you are not\n'
    + '  tired or ill, and drink a glass of water with it\n- Keep the box in a dry place\n';
  check(page, [
    ['Tolmin', 'Take it only when you are not tired or ill, and drink a glass of water with it',
      'Keep the box in a dry place'],
    ['This medicine is safe for grown-up people.', 'Keep the box in a dry place'],
  ], true);
  check(page, [
    ['Tolmin', 'tired or ill, and drink a glass of water with it'],
    ['This medicine is safe for grown-up people.', 'tired or ill, and drink a glass of water with it'],
  ], false);
});

const KESRA = [['Height', '41 m'], ['First light', '1887'], ['Built of', 'granite from the quarry of Tolm and iron'],
  ['Name of the last keeper', 'Anna Berg, who lived there until 1962']];
const TOLM = [['Height', '12 m'], ['First light', '1921'], ['Built of', 'red brick and wood from the north'],
  ['Name of the last keeper', 'Paul Lind, who left the house in 1950']];
/** Ways in which a page writes a list of facts: the text of one, and what stands between two. */
const FACTS = {
  'in one line': [(/** @type {string[]} */ [name, value]) => `${name}: ${value}`, '\n'],
  'in two lines': [(/** @type {string[]} */ [name, value]) => `${name}:\n${value}`, '\n'],
  'with a bold name': [(/** @type {string[]} */ [name, value]) => `**${name}:** ${value}`, '\n'],
  'each a paragraph': [(/** @type {string[]} */ [name, value]) => `${name}: ${value}`, '\n\n'],
  'as points': [(/** @type {string[]} */ [name, value]) => `- ${name}: ${value}`, '\n'],
};

test('each line of a list of facts can be quoted alone, but only with its own name', () => {
  for (const [textOf, joint] of /** @type {Array<[(fact: string[]) => string, string]>} */ (Object.values(FACTS))) {
    const list = (/** @type {string[][]} */ facts) => facts.map(textOf).join(joint);
    const page = `# The lights of Tolm\n\n## Kesra Point Light\n\n${list(KESRA)}\n\n`
      + `## Tolm Harbour Light\n\n${list(TOLM)}\n`;
    KESRA.forEach((fact, i) => {
      check(page, [
        ['The lights of Tolm', 'Kesra Point Light', textOf(fact)], ['Kesra Point Light', textOf(fact)],
        ['Tolm Harbour Light', textOf(TOLM[i])],
        ...KESRA.slice(i + 1).map((other) => ['Kesra Point Light', textOf(fact), textOf(other)]),
      ], true);
      check(page, [
        ['Kesra Point Light', textOf(TOLM[i])],
        ...KESRA.slice(i + 1).flatMap(([, value]) => [
          ['Kesra Point Light', `${fact[0]}: ${value}`], ['Kesra Point Light', `${fact[0]}:`, value],
          [`${fact[0]}:`, value],
        ]),
      ], false);
    });
  }
});

test('a fact of one record is not shown for another record', () => {
  const [kiel, bonn, tolm] = [['Kiel', 'closed', 'A. Berg'], ['Bonn', 'open', 'B. Tal'], ['Tolm', 'open', 'C. See']]
    .map(([place, state, head]) => [`Station: ${place}`, `Status: ${state}`, `Head: ${head}`]);
  for (const between of ['\n\n', '\n']) {
    const page = `# Stations\n\n${[kiel, bonn, tolm].map((record) => record.join('\n')).join(between)}\n`;
    check(page, [
      [kiel[0], kiel[1]], [kiel[0], kiel[2]], [bonn[0], bonn[2]], ['Stations', bonn[0], bonn[1]], ['Stations', tolm[2]],
      // Two records side by side, as in a comparison, and the same fact of both.
      [kiel[0], kiel[1], bonn[0], bonn[1]], [kiel[0], bonn[0], bonn[2]], [kiel[1], bonn[1]],
    ], true);
    check(page, [
      [kiel[0], bonn[1]], [kiel[0], bonn[2]], ['Stations', kiel[0], bonn[1]], [kiel[0], tolm[1]], [bonn[0], tolm[2]],
      [kiel[1], bonn[2]], [kiel[0], kiel[1], bonn[2]],
    ], false);
  }
  // A name twice in a row is still the same record.
  const phones = '# Offices\n\nOffice: Kiel\nPhone: 11 20\nPhone: 11 21\nFax: 11 22\n';
  check(phones, [['Office: Kiel', 'Phone: 11 21'], ['Office: Kiel', 'Fax: 11 22']], true);
});

test('a line with a colon over a paragraph does not go with the paragraph below the next one', () => {
  const [adults, children] = ['adults', 'children'].map((who) => `For ${who} the doctors recommend this dose:`);
  const [one, half] = ['Take one tablet with water every evening.', 'Take half a tablet with water in the morning.'];
  const page = `# The syrup\n\n${[adults, one, children, half].join('\n\n')}\n`;
  check(page, [[adults, one], [children, half], [adults, one, children, half], ['The syrup', children, half]], true);
  check(page, [[adults, half], ['The syrup', adults, half]], false);
});

test('one line that looks like a fact may be the start of a wrapped sentence', () => {
  const page = '# Tolm Light\n\nNote: visitors may go up to the lamp in summer, but they may not\nstay there at night. '
    + 'It is cold.\n';
  check(page, [
    ['Tolm Light', 'Note: visitors may go up to the lamp in summer, but they may not stay there at night.'],
  ], true);
  check(page, [['Tolm Light', 'stay there at night. It is cold.']], false);
});

test('what stands behind a name and a colon is not quoted without the name', () => {
  const page = '# Rules of the park\n\nThe park is open all day. Forbidden: dogs and cats of any size.\n\n'
    + '- Allowed: birds in a cage\n- Forbidden: bicycles and cars of visitors\n';
  check(page, [
    ['Rules of the park', 'Forbidden: dogs and cats of any size.'],
    ['The park is open all day.', 'Allowed: birds in a cage'],
  ], true);
  check(page, [
    ['Rules of the park', 'dogs and cats of any size.'], ['The park is open all day.', 'bicycles and cars of visitors'],
  ], false);
});

test('a quotation does not begin right behind a "not"', () => {
  const page = 'Not supported:\n\n* Windows 7 and earlier versions\n\nYou should never take more than 5 mg of it.\n\n'
    + 'Do you smoke? If not, take the smaller box of the two.\n';
  check(page, [['Not supported:', 'Windows 7 and earlier versions'], ['take the smaller box of the two.']], true);
  check(page, [['Supported:', 'Windows 7 and earlier versions'], ['take more than 5 mg of it.']], false);
});

test('the cells of one row do not go with the name of another', () => {
  for (const edge of ['', '|']) {
    const row = (/** @type {string[]} */ ...cells) => `${edge} ${cells.join(' | ')} ${edge}`.trim();
    const head = row('Tool', 'Time', 'Memory', 'Price');
    const page = `# Tools\n\n${head}\n${row('---', '---', '---', '---')}\n${row('Tolm', '9 s', '80 MB', '12 euros')}\n`
      + `${row('Kesra in the new version', '4 s', '95 MB', '3 euros')}\n${row('Marbeck', '7 s', '60 MB', '5 euros')}\n`;
    check(page, [
      [head, row('Kesra in the new version', '4 s', '95 MB', '3 euros')],
      [head, 'Kesra in the new version', '95 MB | 3 euros'], ['Tools', head, 'Marbeck | 7 s | 60 MB | 5 euros'],
    ], true);
    check(page, [
      [head, 'Kesra in the new version', '7 s | 60 MB | 5 euros'], [head, 'Tolm', '4 s | 95 MB | 3 euros'],
      [head, 'Tolm | 9 s | 80 MB', '95 MB | 3 euros'], ['Tools', '7 s | 60 MB | 5 euros'],
    ], false);
  }
});
