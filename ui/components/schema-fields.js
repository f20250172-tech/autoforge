// @ts-check
/** A form generated from a JSON Schema, with a raw JSON editor for schemas that simple fields cannot express. */
import { h } from '../dom.js';
import { fieldsFromSchema, parseJson, readFields } from '../schema-form.js';
import { checkbox, field, input, select, textarea } from './ui.js';

/**
 * @param {any} schema
 * @returns {{ element: HTMLElement, read: () => { ok: boolean, value: any } }} `read` shows the problems next to the
 *   fields and focuses the first one
 */
export function schemaFields(schema) {
  const fields = fieldsFromSchema(schema);
  return fields ? simpleForm(fields) : rawForm(schema);
}

/** @param {import('../schema-form.js').Field[]} fields */
function simpleForm(fields) {
  const controls = fields.map((f) => {
    const hint = f.description || undefined;
    if (f.type === 'boolean') {
      const node = checkbox(f.label, f.default === true, { hint });
      return { f, node, control: node.input, read: () => /** @type {string | boolean} */ (node.input.checked) };
    }
    /** @type {any} */
    let control;
    if (f.type === 'enum') {
      const chosen = f.options.indexOf(f.default);
      control = select(
        [{ value: '', label: 'Choose…' }, ...f.options.map((o, i) => ({ value: String(i), label: o === null ? 'None' : String(o) }))],
        chosen >= 0 ? String(chosen) : '',
        { required: f.required },
      );
    } else {
      const common = { value: f.default === undefined || f.default === null ? '' : String(f.default), required: f.required };
      control = f.multiline ? textarea(common) : input({ ...common, inputmode: f.type === 'string' ? undefined : f.type === 'integer' && (f.min ?? -1) >= 0 ? 'numeric' : 'text' });
    }
    const node = field(f.label, control, { hint, optional: !f.required });
    return { f, node, control, read: () => /** @type {string | boolean} */ (control.value) };
  });
  return {
    element: h('div', { class: 'stack' }, controls.length > 0 ? controls.map((c) => c.node) : h('p', { class: 'hint' }, 'Nothing to fill in.')),
    read() {
      const { value, errors } = readFields(fields, Object.fromEntries(controls.map((c) => [c.f.name, c.read()])));
      let first = null;
      for (const c of controls) {
        const message = errors[c.f.name] ?? '';
        /** @type {any} */ (c.node).setError?.(message);
        if (message && !first) first = c.control;
      }
      first?.focus();
      return { ok: first === null, value };
    },
  };
}

/** @param {any} schema */
function rawForm(schema) {
  const control = textarea({ rows: 8, class: 'code', spellcheck: 'false', value: '{\n  \n}' });
  const node = field('Answer as JSON', control, {
    hint: 'This question needs a structured answer. Write a JSON object that follows the description below.',
  });
  return {
    element: h('div', { class: 'stack' }, node, h('details', null, h('summary', null, 'What the answer must look like'), h('pre', { class: 'code-block', tabindex: '0' }, JSON.stringify(schema ?? {}, null, 2)))),
    read() {
      const parsed = parseJson(control.value);
      node.setError(parsed.ok ? '' : parsed.message);
      if (!parsed.ok) control.focus();
      return { ok: parsed.ok, value: parsed.ok ? parsed.value : undefined };
    },
  };
}
