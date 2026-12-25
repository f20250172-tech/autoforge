// @ts-check
/**
 * The support-site blueprint has to pass its own checks with ANY valid configuration, not only with its sample
 * business: the builder throws a customised site away when its checks fail. (Found by the first live build, where two
 * test files of the template still assumed the sample furniture shop.)
 *
 * Runs the blueprint's verify commands in copies of the template that describe very different businesses.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyBlueprintProject } from '../../src/builder/pipeline.js';
import { validate } from '../../src/core/schema-validate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BLUEPRINT = path.join(ROOT, 'blueprints', 'support-site');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'blueprint-configs');
const manifest = JSON.parse(fs.readFileSync(path.join(BLUEPRINT, 'blueprint.json'), 'utf8'));
const TEMPLATE = path.join(BLUEPRINT, manifest.templateDir);

/** @type {Record<string, string>} what each configuration stands for */
const CONFIGS = {
  'minimal.json': 'only the required fields; everything else is a default',
  'candle-studio.json': 'written by a free model during a real build',
  'photographer-chat-off.json': 'another language and currency, chat and customer updates switched off',
};

test('the support-site blueprint verifies with very different configurations', { concurrency: 3, timeout: 420_000 }, async (t) => {
  await Promise.all(Object.entries(CONFIGS).map(([file, what]) => t.test(`${file}: ${what}`, async () => {
    const config = JSON.parse(fs.readFileSync(path.join(FIXTURES, file), 'utf8'));
    const checked = validate(manifest.configSchema, config);
    assert.deepEqual(checked.ok ? [] : checked.errors, [], 'the fixture must be a configuration the builder would accept');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-blueprint-'));
    try {
      fs.cpSync(TEMPLATE, dir, {
        recursive: true,
        filter: (source) => !/(^|[\\/])(node_modules|data)$/.test(source) && !/\.db(-wal|-shm)?$/.test(source),
      });
      fs.writeFileSync(path.join(dir, manifest.configFile), JSON.stringify(config, null, 2));
      // The final verification as a build runs it, with the guard around the test run.
      const { ok, checks: results, failures, testsPassed, testsFailed } = await verifyBlueprintProject(
        /** @type {any} */ ({ manifest, dir: BLUEPRINT, source: 'builtin' }), dir, new AbortController().signal);
      assert.deepEqual(failures.map((f) => `[${f.check}] ${f.title}\n${f.detail.slice(0, 1500)}`), []);
      assert.deepEqual(results.map(({ name, ok: passed, skipped }) => [name, passed, skipped]),
        [...manifest.verify.map((/** @type {{ name: string }} */ step) => [step.name, true, false]), ['secrets', true, false]]);
      assert.equal(ok, true);
      assert.ok((testsPassed ?? 0) > 500, `only ${testsPassed} tests ran`);
      assert.equal(testsFailed, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  })));
});

test('the configuration schema of the blueprint refuses misspelt keys, so that a model is asked again', () => {
  const sample = JSON.parse(fs.readFileSync(path.join(TEMPLATE, manifest.configFile), 'utf8'));
  assert.equal(validate(manifest.configSchema, sample).ok, true, 'the shipped sample is valid');
  const typo = structuredClone(sample);
  typo.chat.handollMessage = typo.chat.handoffMessage;
  delete typo.chat.handoffMessage;
  const result = validate(manifest.configSchema, typo);
  assert.equal(result.ok, false);
  assert.match(JSON.stringify(result.errors), /chat\.handollMessage.*unexpected property \(allowed: [^)]*handoffMessage/);
});
