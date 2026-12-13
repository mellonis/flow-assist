import { expect, test } from 'bun:test';
import { compatible, valuePropFor } from '../index';

test('valuePropFor names the value prop per stateful type', () => {
  expect(valuePropFor('TextInput')).toBe('value');
  expect(valuePropFor('Select')).toBe('value');
  expect(valuePropFor('ListSelect')).toBe('value');
  expect(valuePropFor('ListMultiSelect')).toBe('value');
  expect(valuePropFor('Checkbox')).toBe('checked');
  expect(valuePropFor('ScrollBox')).toBe('offset');
  expect(valuePropFor('Text')).toBeUndefined();
  expect(valuePropFor('toString')).toBeUndefined();
  expect(valuePropFor('constructor')).toBeUndefined();
});

test('compatible reads a number or a list of numbers, missing is 1', () => {
  expect(compatible(1)).toEqual({ ok: true });
  expect(compatible([2, 1])).toEqual({ ok: true });
  expect(compatible(undefined)).toEqual({ ok: true });
  expect(compatible(2, 1)).toEqual({ ok: false, why: 'incompatible: pluginUi 2 is not among the vocabulary numbers this client provides (1)' });
  expect(compatible([2, 3], 1)).toEqual({ ok: false, why: 'incompatible: pluginUi 2, 3 are not among the vocabulary numbers this client provides (1)' });
});

test('compatible refuses a declaration that is not a number or a list of numbers, and says so', () => {
  expect(compatible([])).toEqual({ ok: false, why: 'incompatible: pluginUi [] is not a number or a list of numbers' });
  expect(compatible([1, 1.5])).toEqual({ ok: false, why: 'incompatible: pluginUi [1,1.5] is not a number or a list of numbers' });
  expect(compatible('1' as never)).toEqual({ ok: false, why: 'incompatible: pluginUi "1" is not a number or a list of numbers' });
});
