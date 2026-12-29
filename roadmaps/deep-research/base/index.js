// @ts-check
/**
 * Entry of a research tool. The tool itself is one function in src/, named like the tool in capability.json.
 * This file gives it a complete input, checks what it returns, and takes empty fields out. It is part of the tested
 * base: it is never written by a model.
 */
import fs from 'node:fs';
import { checkedResult } from './lib/result.js';

const manifest = JSON.parse(fs.readFileSync(new URL('./capability.json', import.meta.url), 'utf8'));
const { name, inputSchema, offers } = manifest.tools[0];
const { [name]: run } = await import(`./src/${name}.js`);

/** Values that the caller left out get the default of the manifest. @param {Record<string, unknown>} input */
function complete(input) {
  /** @type {Array<[string, { default?: unknown }]>} */
  const fields = Object.entries(inputSchema.properties ?? {});
  const defaults = fields.flatMap(([key, schema]) => (schema.default === undefined ? [] : [[key, schema.default]]));
  return { ...Object.fromEntries(defaults), ...input };
}

export const tools = {
  [name]: async (/** @type {Record<string, unknown>} */ input) => {
    const wanted = complete(input ?? {});
    return checkedResult(offers.role, await run(wanted), wanted);
  },
};
