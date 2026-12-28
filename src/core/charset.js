// @ts-check
/**
 * Text from bytes in the encoding that a server names.
 *
 * Node 22.16 and 24.0 read windows-1252 as if it were Latin-1: "€", curly quotation marks and dashes become control
 * characters. A page and a quote from it would then not match. Newer versions do it right, and this changes nothing
 * for them.
 */

/** What the bytes 0x80 to 0x9f mean in windows-1252; the five that mean nothing stay what they are. */
const WINDOWS_1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/**
 * @param {Uint8Array} data
 * @param {string | undefined} label name of the encoding; UTF-8 when it is missing or nobody knows it
 * @param {{ cut?: boolean }} [options] `cut`: the data ends somewhere in the middle; half a character is left out
 * @returns {string}
 */
export function decodeText(data, label, { cut = false } = {}) {
  let decoder = new TextDecoder();
  try {
    decoder = new TextDecoder(label ?? 'utf-8');
  } catch {
    // An encoding name nobody knows: UTF-8 is the best guess.
  }
  const text = decoder.decode(data, { stream: cut });
  if (decoder.encoding !== 'windows-1252') return text;
  return text.replace(/[\u0080-\u009f]/g, (char) => WINDOWS_1252[char.charCodeAt(0) - 0x80]);
}
