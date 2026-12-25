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
import { runCommand } from '../../src/core/proc.js';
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
      for (const step of manifest.verify) {
        // The builder's own runner: its clean environment is also what lets a test run start inside this test run
        // (with the inherited environment the inner `node --test` would skip every file and still exit with 0).
        const { code, output } = await runCommand({ cmd: step.cmd, args: step.args, cwd: dir, timeoutMs: step.timeoutMs ?? 300_000 });
        const failures = output.split('\n').filter((line) => /^not ok|FAIL|Smoke test FAILED|# fail [1-9]/.test(line)).slice(0, 12);
        assert.equal(code, 0, `"${step.name}" failed with this configuration:\n${failures.join('\n') || output.slice(-1500)}`);
        // An exit code of 0 proves nothing when no test ran.
        if (step.name === 'tests') {
          const passed = Number(/^# pass (\d+)/m.exec(output)?.[1] ?? 0);
          assert.ok(passed > 500, `only ${passed} tests ran`);
          assert.match(output, /^# fail 0$/m);
        } else {
          assert.match(output, /Smoke test passed: \d+ checks\./);
        }
      }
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
