// The screen vocabulary has one definition, in `@flow-assist/plugin-ui`;
// `@flow-assist/remote` re-exports it, so a plugin-side `Frame` and every host-side
// reader meet the same names and the same values.
import { expect, test } from 'bun:test';

// Every vocabulary name survives on the remote index: a name the index stops carrying
// fails this assignment at typecheck.
type RemoteVocabulary = [
  import('@flow-assist/remote').NodeType,
  import('@flow-assist/remote').Props,
  import('@flow-assist/remote').Node,
  import('@flow-assist/remote').Tree,
  import('@flow-assist/remote').Keycap,
  import('@flow-assist/remote').ConsumeSpec,
  import('@flow-assist/remote').Frame,
  import('@flow-assist/remote').KeyEvent,
  import('@flow-assist/remote').FieldEvent,
];

test('@flow-assist/remote still speaks the whole vocabulary', async () => {
  const mod = await import('@flow-assist/plugin-ui');
  expect(typeof mod.valuePropFor).toBe('function');
  // The type names ride the same index; a name the index stops carrying fails the
  // tuple's member accesses first, and this assignment after them.
  const frame: import('@flow-assist/remote').Frame = { surface: null };
  expect(frame.surface).toBeNull();
  // The values ride the same index, and each is the vocabulary's own value.
  const remote = await import('@flow-assist/remote');
  expect(remote.valuePropFor).toBe(mod.valuePropFor);
  expect(remote.compatible).toBe(mod.compatible);
  expect(remote.PLUGIN_UI_V).toBe(mod.PLUGIN_UI_V);
  const words: RemoteVocabulary = ['Box', {}, ['Box'], ['Box'], { action: 'a', label: 'l' }, '*', frame, { name: 'k', id: 'k' }, { id: 'f' }];
  // The frame takes its place in the tuple; the fresh literal beside it is what a
  // reader expects there.
  expect(words[6]).toEqual({ surface: null });
});
