// @ts-check
/**
 * The second set of recorded answers of a kit. It is measured last, when every other check has passed, and its answers
 * never reach the project or a model: a failure says which field or parameter is wrong and where in the code, but not
 * which value was asked for or expected (decision R3). So it finds code that was fitted to the answers in the project.
 */
import { runContract } from '../capabilities/contract.js';
import { checkOf } from './steps/check-result.js';

/** @typedef {import('./kits.js').HeldBack} HeldBack */

export const HELD_BACK_CHECK = 'answers that are not in the project';

const DETAIL_START = 'These answers are not in the project, so their values are not shown. What was wrong:';
const DETAIL_END = 'Every value of the result must be read from the answer, and every parameter from the input. '
  + 'A value that is written into the code for one query is a defect.';

/**
 * @param {{ projectDir: string, signal?: AbortSignal, plan: { files: { path: string }[] },
 *   stack: { heldBack?: HeldBack } }} env of a kit
 * @returns {Promise<{ check: import('../types.js').CheckResult, failures: import('../types.js').Failure[] }>}
 */
export async function checkHeldBack({ projectDir, signal, plan, stack }) {
  const started = Date.now();
  const { entry, spec, cases } = /** @type {HeldBack} */ (stack.heldBack);
  const { role } = /** @type {import('../types.js').ToolOffer} */ (spec.offers);
  const { ok, problems } = await runContract({
    dir: projectDir, entry, tool: spec.name, role, cases: cases(), reveal: false, signal,
  });
  const failures = ok ? [] : [{
    check: HELD_BACK_CHECK,
    files: plan.files.map((file) => file.path),
    title: 'the tool is wrong for other answers of the source',
    detail: [DETAIL_START, ...problems, DETAIL_END].join('\n'),
  }];
  return { check: checkOf(HELD_BACK_CHECK, started, failures), failures };
}
