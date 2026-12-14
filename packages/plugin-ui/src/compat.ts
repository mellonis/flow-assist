// The two pure checks over the vocabulary. Nothing here reads anything but its
// arguments, so a browser renderer and a plugin in any runtime run the same words.
import { PLUGIN_UI_V } from './versions.js';

// The one prop that carries a stateful node's value: `value` for TextInput, Select,
// ListSelect, ListMultiSelect, Grid and Tabs, `checked` for Checkbox, `offset` for
// ScrollBox; a node of any other type keeps no value of its own.
const VALUE_PROP: Record<string, 'value' | 'checked' | 'offset'> = {
  TextInput: 'value', Select: 'value', ListSelect: 'value', ListMultiSelect: 'value',
  Grid: 'value', Tabs: 'value',
  Checkbox: 'checked', ScrollBox: 'offset',
};

export function valuePropFor(type: string): 'value' | 'checked' | 'offset' | undefined {
  // Own keys only: a type name that shadows an `Object.prototype` member (`toString`,
  // `constructor`) carries no value prop and must answer `undefined`, never the member.
  return Object.hasOwn(VALUE_PROP, type) ? VALUE_PROP[type] : undefined;
}

// Whether the vocabulary numbers a plugin declares — a number or a list of them,
// missing is 1 — meet the number its client provides: the plugin is compatible when
// the client's number is one of the plugin's. Both numbers are arguments; a refusal
// says what it read and why the two do not meet.
export function compatible(declared: number | number[] | undefined, provides: number = PLUGIN_UI_V): { ok: true } | { ok: false; why: string } {
  const apis = declared === undefined ? [1] : Array.isArray(declared) ? declared : [declared];
  if (!apis.length || !apis.every((n) => Number.isInteger(n) && n > 0)) {
    return { ok: false, why: `incompatible: pluginUi ${JSON.stringify(declared)} is not a number or a list of numbers` };
  }
  if (!apis.includes(provides)) {
    // The singular verb is the pinned single-number sentence; a list takes the plural,
    // the way `src/loader/compat.ts` inflects its `hostApi` sentence.
    return { ok: false, why: `incompatible: pluginUi ${apis.join(', ')} ${apis.length > 1 ? 'are' : 'is'} not among the vocabulary numbers this client provides (${provides})` };
  }
  return { ok: true };
}
