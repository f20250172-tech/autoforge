// @ts-check
/** Finds the DOI in what a tool is given. */

/** The addresses of the register itself. Others can go on after the DOI (".../doi/10.1000/182/full"): not read. */
const REGISTER = /^(?:https?:\/\/)?(?:dx\.|www\.)?doi\.org\/([^\s?]+)/i;

/** @param {string} text @returns {string} */
function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a % that belongs to the DOI
  }
}

/**
 * @param {unknown} text a DOI, alone or after "doi:", or its address at doi.org
 * @returns {string} the DOI with every character that belongs to it, or "" when there is none
 */
export function findDoi(text) {
  if (typeof text !== 'string') return '';
  const given = text.trim().replace(/^[(<[](.+)[)>\]]$/, '$1'); // brackets around all of it belong to the sentence
  const address = REGISTER.exec(given)?.[1];
  const plain = address === undefined ? given.replace(/^doi:\s*/i, '') : decoded(address);
  return /^10\.\d{4,9}\/\S+/.exec(plain)?.[0] ?? '';
}
