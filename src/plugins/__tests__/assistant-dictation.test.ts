// The dictation key's table: the chat binds `dictate` to ctrl+l, the resolved map
// carries it as the one-element binding the dispatcher matches (`isKey`), and the
// person's `config.keys.dictate` rebinds it — `buildKeys` does the merging; the test
// is the pin.
import { expect, test } from 'bun:test';
import { z } from 'zod';
import { buildKeys } from '../../loader/registry';
import { buildAssistantPlugin } from '../assistant';

const assistantPlugin = () => {
  const make = ((_: string, shape: unknown) => shape) as never;
  return buildAssistantPlugin({ renders: {}, config: {}, make, z } as never) as unknown as {
    name: string;
    keys: Record<string, string | string[]>;
  };
};

test('dictation: the chat binds dictate to ctrl+l, and config rebinds it', () => {
  const assistant = assistantPlugin();
  // The table itself says ctrl+l — what the hints draw and the pin protects.
  expect(assistant.keys.dictate).toBe('ctrl+l');
  // The resolved map the app and the daemon act on.
  expect(buildKeys([assistant as never]).dictate).toEqual(['ctrl+l']);
  // The person's global override wins over the default (`ctrl+space` reads back as the
  // terminal's own name for it — `canonicalBinding`'s work, not this pin's).
  expect(buildKeys([assistant as never], { keys: { dictate: 'ctrl+k' } }).dictate).toEqual(['ctrl+k']);
  // So does the plugin's own namespace.
  expect(buildKeys([assistant as never], { plugins: { assistant: { keys: { dictate: 'ctrl+j' } } } }).dictate).toEqual(['ctrl+j']);
  // And an empty binding disables it, as any action's does.
  expect(buildKeys([assistant as never], { keys: { dictate: [] } }).dictate).toEqual([]);
});
