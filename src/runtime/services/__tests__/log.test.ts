// The host log: a known secret never lands in it, whoever appends the line.
import { afterEach, expect, test } from 'bun:test';
import { buildSecretSet, setActiveSecrets } from '../../../assistant/secrets.ts';
import { createLogService, LOG_MAX_LINES } from '../log.ts';

afterEach(() => setActiveSecrets(null));

test('a line holding a known secret is kept with the secret taken out', () => {
  const token = 'log-secret-value-000001';
  setActiveSecrets(buildSecretSet({}, { MY_TOKEN: token }));
  const log = createLogService({});
  log.append(`[mcp] header ${token}`);
  expect(log.read()[0]).toEndWith('[mcp] header ‹secret MY_TOKEN›');
});

test('the revision says the log grew where the ring halts the length', () => {
  // Past the ring's cap the buffer keeps `LOG_MAX_LINES` lines and drops the head:
  // the length stays flat while the log plainly grows, so a reader tells growth by
  // the revision — identical line texts make a tail check guess.
  const log = createLogService({});
  for (let i = 0; i < LOG_MAX_LINES + 1; i++) log.append(`line ${i}`);
  expect(log.read()).toHaveLength(LOG_MAX_LINES);
  expect(log.revision()).toBe(LOG_MAX_LINES + 1);
  log.append('one more');
  expect(log.read()).toHaveLength(LOG_MAX_LINES); // the length cannot say it…
  expect(log.revision()).toBe(LOG_MAX_LINES + 2); // …the revision can
});
