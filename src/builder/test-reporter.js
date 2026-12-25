// @ts-check
/**
 * A reporter for `node --test` that writes one JSON object about what the readable report does not say: tests that
 * were registered but never reported (something ended the process first), and the files of skipped tests.
 * Used by `test-run.js` next to the TAP reporter.
 */

/** @typedef {{ name: string, file: string }} TestName */
/** @typedef {{ lost: TestName[], skipped: TestName[] }} Registry */

/**
 * The runner of Node.js loads reporters by their default export, hence the exception from the style rules.
 * @param {AsyncIterable<{ type: string, data: any }>} source
 */
export default async function* reportRegistry(source) {
  /** @type {Map<string, TestName & { open: number }>} */
  const registered = new Map();
  /** @type {TestName[]} */
  const skipped = [];
  for await (const { type, data } of source) {
    if (type === 'test:enqueue' || type === 'test:complete') {
      const key = JSON.stringify([data.file, data.nesting, data.line, data.column, data.name]);
      const entry = registered.get(key) ?? { name: data.name, file: data.file ?? '', open: 0 };
      entry.open += type === 'test:enqueue' ? 1 : -1;
      registered.set(key, entry);
    } else if (type === 'test:pass' && (data.skip !== undefined || data.todo !== undefined)) {
      skipped.push({ name: data.name, file: data.file ?? '' });
    }
  }
  const lost = [...registered.values()].filter((entry) => entry.open > 0).map(({ name, file }) => ({ name, file }));
  yield JSON.stringify({ lost, skipped });
}
