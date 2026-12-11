import { expect, test } from 'bun:test';
import { completionScript } from '../completion-scripts';

// Each shell script is the thin seam between the shell's Tab and
// `flow-assist __complete <prior words…> <prefix>`: it hands over the words before the
// cursor and the word being typed as SEPARATE arguments, the prefix quoted so an
// empty one reaches the CLI as an empty word (that is every `X <TAB>` case).
test('the zsh script completes through __complete', () => {
  const script = completionScript('zsh')!;
  expect(script).toContain('#compdef flow-assist');
  expect(script).toContain('__complete');
  expect(script).toContain('words[2,$((CURRENT-1))]');
  expect(script).toContain('${words[CURRENT]}');
  expect(script).toContain('compadd');
});

test('the bash script completes through __complete', () => {
  const script = completionScript('bash')!;
  expect(script).toContain('complete -F');
  expect(script).toContain('__complete');
  expect(script).toContain('COMP_WORDS[@]:1:$((COMP_CWORD-1))');
  expect(script).toContain('"${COMP_WORDS[COMP_CWORD]}"');
});

test('the fish script completes through __complete', () => {
  const script = completionScript('fish')!;
  expect(script).toContain('complete -c flow-assist');
  expect(script).toContain('__complete');
  expect(script).toContain('commandline -opc');
  expect(script).toContain('commandline -ct');
});

test('an unknown shell has no script', () => {
  expect(completionScript('nu')).toBeNull();
});
