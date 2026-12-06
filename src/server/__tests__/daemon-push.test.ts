// The daemon's `openScreen` push is a wire line like any other: its `params` can carry
// what an environment secret names, and the secret never leaves this process in clear
// (R17). The push goes through the same `redactDeep` choke point as every event.
import { afterEach, expect, test } from 'bun:test';
import { refreshSecrets, setSecretsEnv } from '../../assistant/secrets.ts';
import { restoreSecretsEnv } from '../../__tests__/helpers/scripted.ts';
import { screenPush } from '../daemon.ts';

afterEach(() => { restoreSecretsEnv(); refreshSecrets(undefined); });

test('an openScreen push reaches the client with its secret params redacted', () => {
  const secret = 'sk-screen-push-secret-1234';
  setSecretsEnv(() => ({ SCREEN_PUSH_TOKEN: secret }));
  refreshSecrets(undefined);
  const line = JSON.stringify(screenPush({
    type: 'openScreen',
    id: 'desk',
    request: 'screen-1',
    plugin: 'notes:board',
    params: { token: secret, filter: 'mine' },
  }));
  expect(line).not.toContain(secret);
  expect(line).toContain('‹secret SCREEN_PUSH_TOKEN›');
  expect(line).toContain('"filter":"mine"');
});
