// @ts-check
/** forge research measure, with what it takes in its help: somebody may start it only to see what it does. */
import { measureCommand as command } from '../research/measure/command.js';

/** @type {import('./context.js').Command} */
export const measureCommand = {
  ...command,
  details: `For people who change AutoForge or compare models. It asks questions with known answers and checks the \
reports.

This takes many questions to the language models. With the size "medium" and one judge it normally takes up to:
6       to test the judge (--judge alone)
252     for the short test (--smoke)
2,958   for all questions, three times each (--all)
Free models often answer only about 20 questions a day. It then waits and goes on by itself, for days if it must.
--plan shows the number for your choice and starts nothing.

Stop it with Ctrl+C at any time, and go on with --folder. It works in a data directory of its own and does not change \
yours. More about it: docs/MEASURING.md`,
};
