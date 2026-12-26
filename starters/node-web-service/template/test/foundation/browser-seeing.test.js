// @ts-check
/**
 * What the driver in lib/browser-testing.js calls seen, which texts it finds, and which of several buttons it presses.
 * Each rule is tried from both sides: what a person cannot see or did not mean, and an honest page that must pass.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openBrowser } from '../../lib/browser-testing.js';
import { start, tempDir } from './helper.js';

/**
 * A page with this content, in a browser.
 * @param {import('node:test').TestContext} t @param {string} body @param {string} [css] @param {string} [script]
 * @returns {Promise<any>}
 */
async function show(t, body, css = '', script = '') {
  const browser = await openBrowser(t, { waitMs: 40 });
  const publicDir = tempDir(t);
  const head = '<!doctype html><title>x</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css">'
    + '<script type="module" src="/main.js"></script>';
  for (const [name, text] of Object.entries({ 'index.html': head + body, 'style.css': css, 'main.js': script })) {
    fs.writeFileSync(path.join(publicDir, name), text);
  }
  return browser.open(await start(t, undefined, { publicDir }), '/index.html');
}

/** A click on a button writes its `value` into #out. */
const TELL = `document.addEventListener('click', (event) => {
  if (event.target.localName === 'button') document.querySelector('#out').textContent += event.target.value;
});`;

test('a text is found as it is read and as it is written, whatever the style does to its letters', async (t) => {
  const page = await show(t, `<ul id="list"><li>Ann <span class="badge">open</span> <button value="a">Cancel</button></li>
    <li>Bob <span class="badge">paid</span> <button value="b">Cancel</button></li></ul><p id="out"></p>`,
  '#list { text-transform: uppercase; }', TELL);
  await page.waitForText('#list', 'open');
  await page.waitForText('#list', 'OPEN');
  await page.waitForText('.badge', /^paid$/);
  await page.click('button', 'Cancel', { beside: 'Bob' });
  assert.equal(await page.text('#out'), 'b');
  assert.equal(await page.text('.badge'), 'open');
  for (const text of ['open', 'OPEN']) await assert.rejects(page.waitForTextGone('#list', text), /still shows "ANN OPEN/);
  await assert.rejects(page.waitForText('#list', 'Open'), /shows instead: "ANN OPEN/, 'neither read nor written');
});

test('the first letter of a text may be a capital or not where it begins the text or a sentence, and nowhere else', async (t) => {
  // From a real build: a later step wrote "No dates are open." where the test of a kept step waited for "no dates are
  // open", and the kept step was lost. And from the review of the first, too wide answer to it: "Deleted" must not be
  // found in "The note could not be deleted.", or a test of a Delete that never works passes.
  const page = await show(t, `<p id="none">No dates are open.</p><p id="two">Saved. no changes were needed.</p>
    <p id="error">The note could not be deleted.</p><p id="ok">Deleted</p>`);
  await page.waitForText('#none', 'no dates are open');
  await page.waitForText('#none', 'No dates are open');
  await page.waitForText('#two', 'No changes were needed'); // the beginning of a sentence
  await page.waitForText('#ok', 'deleted');
  await assert.rejects(page.waitForTextGone('#none', 'no dates are open'), /still shows/, 'and it is not gone either');
  // The other side.
  await assert.rejects(page.waitForText('#error', 'Deleted'), /shows instead: "The note could not be deleted\."/);
  await assert.rejects(page.waitForText('#none', 'Dates are open'), /shows instead/, 'not in the middle of a sentence');
  await assert.rejects(page.waitForText('#none', 'NO DATES ARE OPEN'), /shows instead/, 'only the first letter');
  await page.waitForTextGone('#error', 'Deleted');
});

test('a text that is hidden is gone; one in a folded part is not shown, and still there', async (t) => {
  const page = await show(t, `<ul id="list"><li>Ann <span hidden>done</span></li><li hidden>Bob</li></ul>
    <div id="faq"><h2>Price?</h2><div class="panel"><p>Ten a month</p></div></div>`, `.panel { max-height: 0; overflow: hidden; }
    ul { text-transform: uppercase; }`);
  for (const text of ['done', 'Bob', 'BOB']) await page.waitForTextGone('#list', text);
  await assert.rejects(page.waitForText('#list', 'done'), /shows instead: "ANN"/);
  await assert.rejects(page.waitForTextGone('#faq', 'Ten'),
    /still has .*: it is still in the page, inside <div class="panel">, which is closed: it has no height\. Gone is what/);
  await assert.rejects(page.waitForText('#faq', 'Ten'),
    /the text is there, but the element <p> is not visible: it is inside <div class="panel">, which is closed/);
});

test('what is closed, covered, cut off or outside is not seen, and the message says which', async (t) => {
  const page = await show(t, `<div id="panel"><p>Monday</p></div><details><summary>More</summary><p id="more">Text</p></details>
    <div id="under"><p id="below">Text</p><div id="cover"></div></div><p id="away">Text</p><p id="left">Text</p>
    <p id="reader">Text</p><div id="track"><p>One</p><p id="next">Two</p></div>
    <section hidden><p id="off">Text</p></section><p id="faint">Text</p><p id="unseen">Text</p><p id="none">Text</p>
    <div id="flat">Text</div><p id="empty"></p>`,
  `#panel { max-height: 0; overflow: hidden; } #under { position: relative; } #reader { clip: rect(0, 0, 0, 0); }
    #cover { position: absolute; inset: 0; background: white; } #away { position: fixed; top: 9999px; }
    #left { position: absolute; left: -9999px; } #reader { position: absolute; width: 1px; height: 1px; overflow: hidden; }
    #track { height: 40px; overflow: hidden; } #track p { margin: 0; height: 40px; }
    #faint { opacity: 0; } #unseen { visibility: hidden; } #none { display: none; } #flat { height: 0; overflow: hidden; }`);
  /** @type {[string, RegExp][]} */
  const there = [
    ['#panel', /it is closed: it has no height/], ['#flat', /it is closed: it takes no room/], ['#panel p', /inside <div id="panel">, which is closed/],
    ['#faint', /it has the style opacity: 0/], ['#below', /it is covered by <div id="cover">/],
    ['#away', /it is outside of what the page can show/], ['#left', /it is outside of what the page can show/],
    ['#reader', /it is cut off by the style clip/], ['#next', /inside <div id="track">, which cuts it off/],
  ];
  /** @type {[string, RegExp][]} */
  const gone = [
    ['#more', /inside <details>, which is closed/], ['#off', /inside <section>, which has the attribute hidden/],
    ['#unseen', /it has the style visibility: hidden/], ['#none', /it has the style display: none/], ['#empty', /it is empty/],
  ];
  for (const [selector, why] of [...there, ...gone]) {
    assert.equal(await page.isVisible(selector), false, selector);
    await assert.rejects(page.waitForVisible(selector), why, selector);
  }
  for (const [selector, why] of there) {
    const rest = new RegExp(`it is still in the page, (?:but )?.*${why.source.replace(/^it is /, '')}`);
    await assert.rejects(page.waitForHidden(selector), rest, selector);
    const text = selector.startsWith('#panel') ? 'Monday' : selector === '#next' ? 'Two' : 'Text';
    await assert.rejects(page.waitForTextGone(selector, text), /it is still in the page, /, selector);
  }
  for (const [selector] of gone) {
    await page.waitForHidden(selector);
    await page.waitForTextGone(selector, 'Text');
  }
});

test('what a person can scroll to or sees through something else is seen, and the page is left where it was', async (t) => {
  const page = await show(t, `<div id="veil"></div><p id="where">0</p><div id="area"><p>First</p><p id="last">Last</p></div>
    <div id="card"><button id="menu" disabled>Menu</button><p id="drop">Drop</p></div><p id="plain">Plain</p>
    <div id="long"><p id="end">End</p></div><button id="low" value="x">Low</button><p id="out"></p>
    <dialog id="ask">Sure?</dialog>`,
  `#veil { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.4); pointer-events: none; }
    #where { position: fixed; top: 0; } #area { height: 60px; overflow: auto; } #area p { height: 200px; }
    #card { height: 30px; overflow: hidden; } #drop { position: absolute; margin-top: 10px; } #plain { pointer-events: none; }
    #long { padding-top: 4000px; }`,
  `${TELL} document.querySelector('#low').addEventListener('click', () => document.querySelector('#ask').showModal());`);
  for (const selector of ['#where', '#area', '#last', '#menu', '#drop', '#plain', '#end', '#long', '#low', 'body']) {
    await page.waitForVisible(selector);
  }
  await page.waitForText('#area', 'Last');
  await page.click('#low'); // far below: the action scrolls to it
  assert.equal(await page.text('#out'), 'x');
  await page.waitForText('#ask', 'Sure?');
  await page.waitForVisible('#end'); // behind the open dialog, where nothing can be clicked
});

test('an entry that a failed Delete left behind is not gone, whatever lies over it', async (t) => {
  // From a review: Delete did nothing, its message covered the list, and the test of the page passed.
  const page = await show(t, `<ul id="list"><li>Ann <button id="fails">Delete</button></li><li>Bob <button id="works">Delete</button></li></ul>
    <div id="note" hidden>Something went wrong.</div><div id="ask" hidden>Really? <button id="yes">Yes</button></div>`,
  '#note:not([hidden]), #ask:not([hidden]) { position: fixed; inset: 0; background: #fee; } .out { transform: translateX(-9999px); }',
  `const $ = (id) => document.querySelector(id);
    $('#fails').addEventListener('click', () => { $('#note').hidden = false; });
    $('#works').addEventListener('click', () => { $('#ask').hidden = false; });
    $('#yes').addEventListener('click', () => { $('#works').parentElement.remove(); });
    $('#note').addEventListener('click', () => { $('#note').hidden = true; });`);
  await page.click('#works');
  await assert.rejects(page.waitForTextGone('#list', 'Bob'), /still has "Ann Delete Bob Delete": it is still in the page, covered by <div id="ask">/);
  await page.click('#yes');
  await page.waitForTextGone('#list', 'Bob'); // gone behind the open question as well
  await page.waitForHidden('#works');
  await assert.rejects(page.waitForTextGone('#list', 'Ann'), /covered by <div id="ask">/);
  await page.open('/index.html');
  await page.click('#fails');
  await assert.rejects(page.waitForTextGone('#list', 'Ann'), /still in the page, covered by <div id="note">/);
  await assert.rejects(page.waitForTextGone('li', 'Ann'), /covered by <div id="note">/);
  await assert.rejects(page.waitForHidden('#fails'), /<button id="fails"> is not gone: it is still in the page, covered by <div id="note">/);
  assert.equal(await page.isVisible('#fails'), false);
  await page.click('#note');
  await page.waitForHidden('#note');
  assert.equal(await page.isVisible('#fails'), true);
});

test('looking at something does not scroll the page', async (t) => {
  const page = await show(t, '<div id="long"></div><p id="end">End</p><p id="out"></p>', '#long { height: 4000px; }',
    "document.querySelector('#out').textContent = 'at 0'; addEventListener('scroll', () => { "
      + "if (scrollY > 0) document.querySelector('#out').textContent = 'moved'; });");
  await page.waitForVisible('#end');
  assert.equal(await page.text('#out'), 'at 0');
});

test('a button of another entry is never pressed in place of a missing one', async (t) => {
  const page = await show(t, `<p>Newest request: Ann</p>
    <ul id="list"><li>Ann</li><li>Bob <button value="1">Done</button></li></ul>
    <table id="table"><tr><td>Ann</td><td></td></tr><tr><td>Bob</td><td><button value="2">Done</button></td></tr></table>
    <div id="cards"><div class="card">Ann</div><div class="card new">Bob <button value="3">Done</button></div></div>
    <div id="flat"><h3>Ann</h3><p>x</p><h3>Bob</h3><button value="4">Done</button></div>
    <div id="after"><h3>Bob</h3><button value="4">Done</button><h3>Ann</h3></div>
    <ul id="only"><li>Bob <button value="5">Done</button></li></ul>
    <ul id="two"><li>Ann <button value="6">Done</button> <button value="7">Done</button></li></ul>
    <ul id="same"><li>Ann K. <button value="8">Done</button></li><li>Ann L. <button value="9">Done</button></li></ul>
    <p id="out">-</p>`, '', TELL);
  for (const place of ['#list', '#table', '#cards', '#flat', '#after', '#only']) {
    await assert.rejects(page.click(`${place} button`, 'Done', { beside: 'Ann' }),
      /exactly one visible element.* must be in the entry that shows "Ann", but there are 0\. 1 in other entries/, place);
  }
  for (const place of ['#two', '#same']) {
    await assert.rejects(page.click(`${place} button`, 'Done', { beside: 'Ann' }), /but there are 2\. Name more/, place);
  }
  assert.equal(await page.text('#out'), '-');
  await page.click('#same button', 'Done', { beside: 'Ann L.' });
  assert.equal(await page.text('#out'), '-9');
  await assert.rejects(page.click('#list button', 'Done', { besides: 'Bob' }), /cannot use besides\. Write page\.click/);
  await assert.rejects(page.click('#list button', { beside: 'Bob' }), /cannot use \{"beside":"Bob"\}/);
});

test('the button of the entry that is meant is pressed, however the entry is built', async (t) => {
  /** Each with the entry of somebody else, whose button is never meant. @type {Record<string, (name: string, button: string, n: number) => string>} */
  const entries = {
    'words and a button': (name, button) => `<li><b>${name}</b> <i>Mon</i>${button}<button value="-">Edit</button></li>`,
    'two cells': (name, button) => `<tr><td>${name}</td><td>open ${button}</td></tr>`,
    'cells of divs': (name, button) => `<div class="row"><div class="cell">${name}</div><div class="cell">open ${button}</div></div>`,
    'a list of buttons': (name, button) => `<article><h3>${name}</h3><ul><li>${button}</li><li><button value="-">Edit</button></li></ul></article>`,
    'paragraphs': (name, button) => `<li><p>${name}</p><p>Monday 9:00 ${button}</p></li>`,
    'divs': (name, button) => `<li><div>${name}, x@example.com</div><div>Status: open ${button}</div></li>`,
    'a select beside it': (name, button) => `<li><div>${name}</div><div><label>Status <select><option>open</select></label> ${button}</div></li>`,
    'an article': (name, button) => `<article><p>${name}</p><p>Monday 9:00 ${button}</p></article>`,
    'a line more in one': (name, button, n) => `<li><p>${name}</p><p>Monday 9:00 ${button}</p>${n === 0 ? '<p>By the window</p>' : ''}</li>`,
    'an id each': (name, button, n) => `<li id="b${n}"><p>${name}</p><p>Monday ${button}</p></li>`,
    'cards with an id each': (name, button, n) => `<div class="card" id="c${n}"><p>${name}</p>${n === 0 ? '<p>Note</p>' : ''}<p>Monday ${button}</p></div>`,
    'a list in an article': (name, button) => `<article><h3>${name}</h3><ul><li>By the window</li><li>9:00 ${button}</li></ul></article>`,
    'cells with a class in a list item': (name, button) => `<li><span class="cell">${name}</span> <span class="cell">open ${button}</span></li>`,
    'names and values': (name, button) => `<li><dl><dt>Name</dt><dd>${name}</dd><dt>Status</dt><dd>open ${button}</dd></dl></li>`,
  };
  const wrap = (/** @type {string} */ html) => (html.startsWith('<tr') ? `<table>${html}</table>` : html.startsWith('<li') ? `<ul>${html}</ul>` : html);
  const done = (/** @type {string} */ value) => `<button value="${value}">Done</button>`;
  const all = Object.values(entries);
  const page = await show(t, `${all.map((entry, i) => {
    const [ann, bob, without] = [entry('Ann', done(`${i},`), 0), entry('Bob', done('-'), 1), entry('Ann', '', 0)];
    return `<div id="alone${i}">${wrap(ann)}</div><div id="two${i}">${wrap(ann + bob)}</div><div id="after${i}">${wrap(bob + ann)}</div>
      <div id="wrong${i}">${wrap(without + bob)}</div>`;
  }).join('')}<div id="card"><div>Ann</div><div>${done('c')}</div></div>
    <section id="heading"><h2>Ann</h2><p>12:00</p>${done('h')}</section><p id="out"></p>`, '', TELL);
  for (const [i, what] of Object.keys(entries).entries()) {
    // One card alone, made of divs, cannot be told from a list of divs.
    for (const place of what.startsWith('cards') || what.startsWith('cells of') ? ['two', 'after'] : ['alone', 'two', 'after']) {
      const before = await page.text('#out');
      await page.click(`#${place}${i} button`, 'Done', { beside: 'Ann' });
      assert.equal(await page.text('#out'), `${before}${i},`, `${what}: ${place}`);
    }
    await assert.rejects(page.click(`#wrong${i} button`, 'Done', { beside: 'Ann' }), /but there are 0\. 1 in other entries/, what);
  }
  await page.click('#card button', 'Done', { beside: 'Ann' });
  await page.click('#heading button', 'Done', { beside: 'Ann' });
  assert.match(await page.text('#out'), /,ch$/);
});

test('an entry inside of another one is one of its own, and two buttons in one entry are not guessed at', async (t) => {
  const page = await show(t, `<ul id="answers"><li>Ann <ul><li>Bob <button value="1">Delete</button></li></ul></li></ul>
    <ul id="answered"><li>Bob <button value="2">Delete</button> <ul><li>Ann</li></ul></li></ul>
    <main><article id="page"><h2>Requests</h2><div class="card"><p>Ann</p></div><div class="card"><p>Bob</p><button value="3">Delete</button></div></article></main>
    <article id="lists"><h2>Requests</h2><ul><li>Ann</li></ul><ul><li>Bob <button value="7">Delete</button></li></ul></article>
    <ul id="both"><li><p>Ann</p><p>Mon <button value="4">Delete</button> <button value="5">Delete</button></p></li></ul>
    <button id="far" value="6">Delete</button><p id="out">-</p>`, '', TELL);
  for (const place of ['#answers button', '#answered button', '#page button', '#lists button', '#both button', '#far']) {
    await assert.rejects(page.click(place, 'Delete', { beside: 'Ann' }), /exactly one visible element/, place);
  }
  assert.equal(await page.text('#out'), '-');
  await page.click('#answers button', 'Delete', { beside: 'Bob' });
  await page.click('#page button', 'Delete', { beside: 'Bob' });
  assert.equal(await page.text('#out'), '-13');
});
