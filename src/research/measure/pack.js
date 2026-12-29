// @ts-check
/**
 * The questions with their answers are kept packed.
 *
 * The repository is public, and the research bot reads the web and searches code. A readable answer sheet would be
 * found by it sooner or later, and from then on the measurement would say nothing. Packed means only: no text search
 * finds a word of it. It is no secret, and whoever maintains the questions can unpack them.
 */
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { ConfigError } from '../../core/errors.js';

/** The first line of the file, for people who open it. */
const HEADER = '# Packed on purpose, see docs/MEASURING.md. Unpack with: node bin/measure-questions.js unpack';
const LINE = 116;

/**
 * @param {unknown} data
 * @returns {string} what is written into the file
 */
export function pack(data) {
  const bytes = brotliCompressSync(Buffer.from(JSON.stringify(data)), {
    params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY },
  });
  const lines = bytes.toString('base64').match(new RegExp(`.{1,${LINE}}`, 'g')) ?? [];
  return `${[HEADER, ...lines].join('\n')}\n`;
}

/**
 * @param {string} text
 * @returns {any}
 */
export function unpack(text) {
  const packed = text.split('\n').filter((line) => !line.startsWith('#')).join('');
  try {
    return JSON.parse(brotliDecompressSync(Buffer.from(packed, 'base64')).toString('utf8'));
  } catch (err) {
    throw new ConfigError('The file with the packed questions is damaged. Get it again from the repository.', {
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}
