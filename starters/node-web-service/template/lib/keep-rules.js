// @ts-check
/**
 * A feature makes no new rule for a table of an earlier one: the rows that are stored may break it, and then the site in
 * use does not start; and what the earlier feature stores later would be refused or changed.
 */

/** `word`: in capitals, '' when it stands in quotation marks; `name`: as a name, in lower case
 * @typedef {{ text: string, word: string, name: string }} Token */

/** @param {string} sql @returns {Token[]} without comments */
export const tokensOf = (sql) => [...sql.matchAll(
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\p{L}\p{N}_$]+|\S/gu)]
  .map(([text]) => text)
  .filter((text) => !/^(?:--|\/\*)/.test(text))
  .map((text) => {
    const mark = /^['"`]/.exec(text)?.[0];
    if (text.length < 2 || (mark === undefined && !text.startsWith('['))) {
      return { text, word: text.toUpperCase(), name: text.toLowerCase() };
    }
    const inside = text.slice(1, -1);
    return { text, word: '', name: (mark ? inside.replaceAll(mark + mark, mark) : inside).toLowerCase() };
  });

/** @param {Token[]} tokens @param {number} at where a name begins @returns {number} where it does without IF NOT EXISTS
 * and the schema before it */
const nameAt = (tokens, at) => {
  const first = tokens[at]?.word === 'IF' && tokens[at + 1]?.word === 'NOT' ? at + 3 : at;
  return tokens[first + 1]?.text === '.' ? first + 2 : first;
};

/** What a text creates. `made`: the tokens from the name on.
 * @param {string} sql @param {RegExp} what @returns {Token[][]} */
function created(sql, what) {
  const tokens = tokensOf(sql);
  return tokens.flatMap(({ word }, i) => {
    if (word !== 'CREATE') return [];
    const kind = /^(?:TEMP|TEMPORARY|VIRTUAL|UNIQUE)$/.test(tokens[i + 1]?.word) ? 2 : 1;
    if (!what.test(tokens.slice(i + 1, i + 1 + kind).map((one) => one.word).join(' '))) return [];
    return [tokens.slice(nameAt(tokens, i + 1 + kind))];
  });
}

/** @param {string} sql @returns {string[]} the tables that it creates, in lower case */
export const tablesMadeBy = (sql) => (
  created(sql, /^(?:(?:TEMP|TEMPORARY|VIRTUAL) )?TABLE$/).flatMap(([name]) => (name ? [name.name] : [])));

/** @param {Token[]} made from the name of a trigger or an index on @returns {string} the table that it is for */
const tableOf = (made) => made[nameAt(made, made.findIndex(({ word }) => word === 'ON') + 1)]?.name ?? '';

/** @param {Token[]} trigger @returns {{ refuses: boolean, changes: string[] }} what its body does */
function bodyOf(trigger) {
  const begin = trigger.findIndex(({ word }) => word === 'BEGIN') + 1;
  const end = trigger.findIndex(({ word }, i) => i > begin && word === 'END' && trigger[i - 1].text === ';');
  const body = trigger.slice(begin, end < 0 ? undefined : end);
  const changes = body.flatMap(({ word }, i) => {
    if (word === 'UPDATE' && body[i - 1]?.word !== 'DO') return [body[i + (body[i + 1]?.word === 'OR' ? 3 : 1)]];
    if (word === 'DELETE') return [body[i + 2]];
    if (word !== 'INTO') return [];
    const stop = body.findIndex(({ text }, at) => at > i && text === ';');
    const overwrites = body[i - 1]?.word === 'REPLACE' || body.slice(i, stop < 0 ? undefined : stop)
      .some((token, at, rest) => token.word === 'DO' && rest[at + 1]?.word === 'UPDATE');
    return overwrites ? [body[i + 1]] : [];
  }).map((token) => token?.name ?? '');
  return { refuses: body.some(({ word }, i) => word === 'RAISE' && body[i + 1]?.text === '('), changes };
}

/**
 * @param {string} sql a migration of a feature
 * @param {ReadonlySet<string>} earlier the tables of earlier features, in lower case
 * @throws {Error} when it makes a rule for one of them, with what to write instead
 */
export function requireNoNewRule(sql, earlier) {
  const of = (/** @type {string} */ table) => `the table "${table}", which belongs to an earlier feature`;
  for (const index of created(sql, /^UNIQUE INDEX$/)) {
    const table = tableOf(index);
    if (!earlier.has(table)) continue;
    throw new Error(`The index "${index[0].name}" would allow a value only once in ${of(table)}. Rows that are stored `
      + 'already may have the same one. Make a table of this feature with the UNIQUE column and copy into it: CREATE TABLE '
      + 'customers (email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL) STRICT; INSERT INTO customers SELECT email, '
      + `created_at FROM ${table} WHERE email IS NOT NULL ON CONFLICT DO NOTHING`);
  }
  for (const trigger of created(sql, /^(?:(?:TEMP|TEMPORARY) )?TRIGGER$/)) {
    const { refuses, changes } = bodyOf(trigger);
    if (refuses && earlier.has(tableOf(trigger))) {
      throw new Error(`The trigger "${trigger[0].name}" would refuse rows of ${of(tableOf(trigger))}. Check it in the route `
        + 'of this feature, and answer with an HttpError.');
    }
    const changed = changes.find((one) => earlier.has(one));
    if (changed === undefined) continue;
    throw new Error(`The trigger "${trigger[0].name}" would change or delete rows of ${of(changed)}. Count and combine when `
      + 'the rows are read (JOIN, COUNT), or change them in a route of this feature. A trigger may write into the tables '
      + 'of its own feature');
  }
}
