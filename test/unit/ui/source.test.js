// @ts-check
/** Rules that hold for the whole dashboard, and the pure helpers inside its views. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PROVIDER_PRESETS } from '../../../src/llm/providers.js';
import { buildTree } from '../../../ui/components/file-browser.js';
import { describeTest } from '../../../ui/components/provider-form.js';
import { groupCapabilities } from '../../../ui/views/capabilities.js';
import { groupPresets } from '../../../ui/views/setup.js';

const UI = fileURLToPath(new URL('../../../ui/', import.meta.url));
const files = fs.readdirSync(UI, { recursive: true }).map(String).filter((f) => /\.(js|css|html|svg)$/.test(f));
/** @param {string} file */
const read = (file) => fs.readFileSync(path.join(UI, file), 'utf8');

test('no code path can turn text into HTML or code', () => {
  assert.ok(files.length > 30);
  for (const file of files.filter((f) => f.endsWith('.js'))) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment|\beval\(|new Function|srcdoc=/, file);
  }
});

test('the page obeys the content security policy: nothing inline, nothing from other sites', () => {
  const html = read('index.html');
  assert.doesNotMatch(html, /\son\w+=|\sstyle=|<style|<script(?![^>]*\ssrc=)/i);
  for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.match(url, /^\/ui\//);
    assert.ok(files.includes(path.normalize(url.slice(4))), `${url} exists`);
  }
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    for (const [, url] of read(file).matchAll(/url\(['"]?([^'")]+)/g)) assert.match(url, /^\/ui\//, file);
    assert.doesNotMatch(read(file), /@import/);
  }
});

/** @param {string} hex */
function luminance(hex) {
  const full = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('text colours reach the AA contrast in both themes', () => {
  /** @type {Record<string, string[]>} */
  const tokens = {};
  for (const [, name, light, dark] of read('styles.css').matchAll(/--([\w-]+): light-dark\((#\w+), (#\w+)\)/g)) tokens[name] = [light, dark];
  const pairs = [
    ['ink', 'bg'], ['ink', 'surface'], ['ink', 'surface-2'], ['ink', 'accent-soft'], ['ink', 'ok-soft'], ['ink', 'warn-soft'], ['ink', 'bad-soft'],
    ['muted', 'bg'], ['muted', 'surface'], ['muted', 'surface-2'], ['accent', 'bg'], ['accent', 'surface'], ['accent', 'accent-soft'], ['accent', 'surface-2'],
    ['primary-ink', 'primary'], ['primary-ink', 'primary-hover'], ['ok', 'ok-soft'], ['warn', 'warn-soft'], ['bad', 'bad-soft'], ['bad', 'surface'], ['bad', 'bg'], ['surface', 'warn'], ['surface', 'accent'],
  ];
  for (const [text, ground] of pairs) {
    for (const theme of [0, 1]) {
      const [a, b] = [luminance(tokens[text][theme]), luminance(tokens[ground][theme])].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      assert.ok(ratio >= 4.5, `${text} on ${ground} (${theme ? 'dark' : 'light'}): ${ratio.toFixed(2)}`);
    }
  }
});

test('every preset is offered once, FreeLLMAPI first', () => {
  const groups = groupPresets([...PROVIDER_PRESETS]);
  const ids = groups.flatMap((g) => g.presets.map((p) => p.id));
  assert.equal(ids[0], 'freellmapi');
  assert.equal(ids[1], 'ollama');
  assert.deepEqual([...ids].sort(), PROVIDER_PRESETS.map((p) => p.id).sort());
});

test('capabilities show the version in use, and the newest one to go back to', () => {
  const [a, b] = groupCapabilities([
    { name: 'a', version: '3.0.0', status: 'failed' }, { name: 'a', version: '2.0.0', status: 'active' },
    { name: 'a', version: '1.1.0', status: 'superseded' }, { name: 'a', version: '1.0.0', status: 'superseded' }, { name: 'b', version: '1.0.0', status: 'disabled' },
  ]);
  assert.deepEqual([a.current.version, a.older[0].version], ['2.0.0', '1.1.0']);
  assert.deepEqual([b.current.status, b.older.length], ['disabled', 0]);
});

test('the file tree keeps odd names apart from objects', () => {
  const tree = buildTree(['a/b/c.js', 'a/d.js', '__proto__/x.js', 'constructor']);
  assert.deepEqual([...tree.dirs.keys()], ['a', '__proto__']);
  assert.equal(tree.dirs.get('a')?.dirs.get('b')?.files[0].path, 'a/b/c.js');
  assert.equal(tree.files[0].name, 'constructor');
});

test('the result of a provider test says "It works" only when a model answered', () => {
  const models = [{ model: 'a', state: 'gone', text: 'a: no longer offered' }, { model: 'b', state: 'answers', text: 'b: answers.' }];
  const works = describeTest({ ok: true, detail: 'Connected.', probe: { answered: true, summary: '', models } });
  assert.deepEqual([works.tone, works.title, works.advice], ['ok', 'It works.', '']);
  assert.deepEqual(works.models, [{ ok: false, text: 'a: no longer offered' }, { ok: true, text: 'b: answers.' }]);
  const silent = describeTest({ ok: true, detail: 'Connected.', probe: { answered: false, summary: 'No model answered.', models: [models[0]] } });
  assert.deepEqual([silent.tone, silent.advice], ['warn', 'No model answered.']);
  assert.doesNotMatch(silent.title, /It works/);
  const failed = describeTest({ ok: false, detail: 'rejected the key', probe: null });
  assert.deepEqual([failed.tone, failed.text, failed.models], ['bad', 'rejected the key', []]);
  assert.equal(describeTest({ ok: true }).tone, 'ok');
});
