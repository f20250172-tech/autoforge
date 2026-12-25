// @ts-check
/** Production hours: always on, or windows with days and times. Used by the setup and the settings page. */
import { append, h, uid } from '../dom.js';
import { describeWindow } from '../format.js';
import { button, checkbox, field, input } from './ui.js';

const WEEK = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const DEFAULT_WINDOW = { days: [1, 2, 3, 4, 5], start: '09:00', end: '15:00' };

/**
 * @param {any} settings a ProductionSettings
 * @returns {{ element: HTMLElement, read: () => { enabled: boolean, windows: any[], concurrency: number } | null }}
 *   `read` returns null after it showed what is missing
 */
export function hoursEditor(settings) {
  const mode = uid('hours');
  const always = checkbox('Always on', !settings.enabled, { type: 'radio', name: mode, hint: 'AutoForge works whenever there is something to do.', onChange: update });
  const limited = checkbox('Only at certain times', settings.enabled, {
    type: 'radio', name: mode, hint: 'For example while you are not using this computer. Work that is not finished continues in the next window.', onChange: update,
  });
  const list = h('div', { class: 'stack' });
  const windows = h('div', { class: 'windows stack' }, list, button('Add another time', { icon: 'plus', small: true, onClick: () => addWindow(DEFAULT_WINDOW).focus() }));
  /** @type {Array<{ node: HTMLElement, read: () => any }>} */
  let editors = [];

  /** @param {any} w */
  function addWindow(w) {
    const days = WEEK.map(([day, label]) => {
      const box = h('input', { type: 'checkbox', id: uid('day'), checked: (w.days ?? []).includes(day) });
      return { day: /** @type {number} */ (day), box, node: h('span', { class: 'day' }, box, h('label', { for: box.id }, label)) };
    });
    const start = input({ type: 'time', value: w.start, required: true });
    const end = input({ type: 'time', value: w.end, required: true });
    const startField = field('From', start);
    const endField = field('To', end);
    const error = h('p', { class: 'field-error', role: 'alert', hidden: true });
    const summary = h('p', { class: 'hint', 'aria-live': 'polite' });
    const read = () => ({ days: days.filter((d) => d.box.checked).map((d) => d.day), start: start.value, end: end.value });
    const describe = () => {
      const value = read();
      const overnight = value.start && value.end && value.end <= value.start ? ' (ends the next day)' : '';
      summary.textContent = value.days.length > 0 && value.start && value.end ? `${describeWindow(value)}${overnight}` : '';
    };
    const editor = {
      node: h(
        'fieldset',
        { class: 'window' },
        h('legend', null, 'Working time'),
        h('div', { class: 'days', role: 'group', 'aria-label': 'Days' }, days.map((d) => d.node)),
        h('div', { class: 'times' }, startField, endField, button('Remove this time', { small: true, variant: 'quiet', icon: 'trash', onClick: remove })),
        summary,
        error,
      ),
      read() {
        const value = read();
        const problem = value.days.length === 0 ? 'Choose at least one day.' : !value.start || !value.end ? 'Fill in both times.' : '';
        error.hidden = problem === '';
        error.textContent = problem;
        if (problem) (value.days.length === 0 ? days[0].box : value.start ? end : start).focus();
        return problem ? null : value;
      },
    };
    function remove() {
      editors = editors.filter((e) => e !== editor);
      editor.node.remove();
      update();
      windows.querySelector('button')?.focus();
    }
    editor.node.addEventListener('input', describe);
    describe();
    editors.push(editor);
    append(list, [editor.node]);
    return days[0].box;
  }

  function update() {
    windows.hidden = !limited.input.checked;
    if (limited.input.checked && editors.length === 0) addWindow(DEFAULT_WINDOW);
  }
  for (const w of Array.isArray(settings.windows) ? settings.windows : []) addWindow(w);
  update();

  return {
    element: h('div', { class: 'stack' }, h('fieldset', { class: 'plain' }, h('legend', null, 'When may AutoForge work?'), always, limited), windows),
    read() {
      const enabled = limited.input.checked;
      /** @type {any[]} */
      const values = [];
      for (const editor of editors) {
        const value = editor.read();
        if (value) values.push(value);
        else if (enabled) return null;
      }
      return { enabled, windows: values, concurrency: settings.concurrency ?? 1 };
    },
  };
}
