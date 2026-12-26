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

test('a text that is in the page but hidden is not shown, and is gone', async (t) => {
  const page = await show(t, `<ul id="list"><li>Ann <span hidden>done</span></li><li hidden>Bob</li></ul>
    <div id="faq"><h2>Price?</h2><div class="panel"><p>Ten a month</p></div></div>`, `.panel { max-height: 0; overflow: hidden; }
    ul { text-transform: uppercase; }`);
  for (const text of ['done', 'Bob', 'BOB']) await page.waitForTextGone('#list', text);
  await assert.rejects(page.waitForText('#list', 'done'), /shows instead: "ANN"/);
  await page.waitForTextGone('#faq', 'Ten');
  await assert.rejects(page.waitForText('#faq', 'Ten'),
    /the text is there, but the element <p> is not visible: it is inside <div class="panel">, which is closed/);
});

test('what is closed, covered, cut off or outside is not seen, and the message says which', async (t) => {
  const page = await show(t, `<div id="panel"><p>Monday</p></div><details><summary>More</summary><p id="more">Text</p></details>
    <div id="under"><p id="below">Text</p><div id="cover"></div></div><p id="away">Text</p><p id="left">Text</p>
    <p id="reader">Text</p><div id="track"><p>One</p><p id="next">Two</p></div>
    <section hidden><p id="off">Text</p></section>`,
  `#panel { max-height: 0; overflow: hidden; } #under { position: relative; } #reader { clip: rect(0, 0, 0, 0); }
    #cover { position: absolute; inset: 0; background: white; } #away { position: fixed; top: 9999px; }
    #left { position: absolute; left: -9999px; } #reader { position: absolute; width: 1px; height: 1px; overflow: hidden; }
    #track { height: 40px; overflow: hidden; } #track p { margin: 0; height: 40px; }`);
  /** @type {[string, RegExp][]} */
  const unseen = [
    ['#panel', /it is closed: it has no height/], ['#panel p', /inside <div id="panel">, which is closed/],
    ['#more', /inside <details>, which is closed/], ['#below', /it is covered by <div id="cover">/],
    ['#away', /it is outside of what the page can show/], ['#left', /it is outside of what the page can show/],
    ['#reader', /it is cut off by the style clip/], ['#next', /inside <div id="track">, which cuts it off/],
    ['#off', /inside <section>, which has the attribute hidden/],
  ];
  for (const [selector, why] of unseen) {
    assert.equal(await page.isVisible(selector), false, selector);
    await assert.rejects(page.waitForVisible(selector), why, selector);
    await page.waitForHidden(selector);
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
  const page = await show(t, `<ul id="one"><li>Ann <button value="1">Done</button></li></ul>
    <ul id="list"><li><b>Ann</b> <i>Mon</i><button value="2">Done</button><button value="-">Edit</button></li><li>Bob</li></ul>
    <table id="table"><tr><td>Ann</td><td>open <button value="3">Done</button></td></tr><tr><td>Bob</td><td>open
      <button value="-">Done</button></td></tr></table>
    <div id="rows"><div class="row"><div class="cell">Ann</div><div class="cell">open <button value="4">Done</button></div></div>
      <div class="row"><div class="cell">Bob</div><div class="cell">open <button value="-">Done</button></div></div></div>
    <div id="card"><div>Ann</div><div><button value="5">Done</button></div></div>
    <section id="heading"><h2>Ann</h2><p>12:00</p><button value="6">Done</button></section>
    <article id="menu"><h3>Ann</h3><ul><li><button value="7">Done</button></li><li><button value="-">Edit</button></li></ul></article>
    <p id="out"></p>`, '', TELL);
  for (const place of ['#one', '#list', '#table', '#rows', '#card', '#heading', '#menu']) {
    await page.click(`${place} button`, 'Done', { beside: 'Ann' });
  }
  assert.equal(await page.text('#out'), '1234567');
});
