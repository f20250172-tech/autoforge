#!/usr/bin/env node
// @ts-check
// For whoever maintains the questions that measure the research bot (docs/MEASURING.md). They are kept packed, so that
// the bot cannot find its own answer sheet. The unpacked files must never be committed.
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, ForgeError } from '../src/core/errors.js';
import { pack } from '../src/research/measure/pack.js';
import { PACKED_FILE, readQuestionSet } from '../src/research/measure/questions.js';
import { checkQuestionSet } from '../src/research/measure/set-check.js';
import { checkProofs, readUnpacked, writeUnpacked } from '../src/research/measure/unpacked.js';

const FOLDER = path.resolve(import.meta.dirname, '..', 'measure-unpacked');
const HELP = `node bin/measure-questions.js unpack [folder]   write the questions as readable files
node bin/measure-questions.js pack [folder]     check these files and pack them again
node bin/measure-questions.js check             check the form of the packed questions
node bin/measure-questions.js check --links     also open every source and look for the proof

The folder is ${FOLDER} unless you give another one. Delete it when you are done.`;

/** @param {string[]} problems */
function refuse(problems) {
  if (problems.length > 0) throw new ConfigError(`This has to be corrected first:\n- ${problems.join('\n- ')}`);
}

/** @param {string[]} args */
async function main([command, ...rest]) {
  const folder = path.resolve(rest.find((arg) => !arg.startsWith('-')) ?? FOLDER);
  if (command === 'unpack') {
    if (fs.existsSync(folder) && fs.readdirSync(folder).length > 0) {
      throw new ConfigError(`${folder} is not empty. Changes that were not packed would be lost, so delete it `
        + 'yourself.');
    }
    writeUnpacked(folder, readQuestionSet());
    console.log(`Written to ${folder}. Never commit this folder, and delete it when you are done.`);
  } else if (command === 'pack') {
    const set = readUnpacked(folder);
    refuse(checkQuestionSet(set));
    fs.writeFileSync(PACKED_FILE, pack(set));
    const { fingerprint } = readQuestionSet();
    console.log(`Packed ${set.questions.length} questions into ${PACKED_FILE} (${fingerprint}).`);
    console.log('Measurements with other questions cannot be compared with new ones.');
  } else if (command === 'check') {
    const { questions, calibration } = readQuestionSet();
    refuse(checkQuestionSet({ questions, calibration }));
    console.log(`The form is right: ${questions.length} questions, ${calibration.reports.length} calibration reports.`);
    if (!rest.includes('--links')) return;
    const { proven, notOpened, problems } = await checkProofs(questions, { say: (text) => console.log(`  ${text}`) });
    console.log(`Proofs found: ${proven}. Pages that could not be opened from here: ${notOpened}.`);
    refuse(problems);
  } else {
    console.log(HELP);
  }
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  if (!(err instanceof ForgeError)) throw err;
  console.error(err.message);
  process.exitCode = 1;
}
