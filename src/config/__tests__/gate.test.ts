// The start gate (`configWarnings`): refusal lines only, in two tiers. The schema's
// issues refuse; a config still carrying the removed flat keys is named for its one-time
// move; the marked-default provider's missing endpoint refuses — a NON-default
// provider's missing endpoint is a note in `llmConfigNotes`, never a refusal, so a
// person whose secondary token is not exported still starts on the default. The model
// id is no gate condition: the unset-first-model floor sends no model id.
import { expect, test } from 'bun:test';
import { configDir, configWarnings, hostStateDir } from '../load';
import { llmConfigNotes } from '../../assistant/llm-endpoint';

// The gate resolves the token from the environment, exactly as every caller does —
// each test names the variables it needs set or absent, and they are put back after.
const withEnv = (vars: Record<string, string | undefined>, run: () => void): void => {
  const saved = Object.keys(vars).map((k) => [k, process.env[k]] as const);
  try {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    run();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

const FLAT_LINE = 'config: ai.provider/ai.baseUrl/ai.tokenEnv/ai.model/ai.models/ai.roles are gone — move them to ai.providers.default (docs/config.md)';
const completeDefault = {
  default: true,
  wire: 'openai',
  baseUrl: 'https://one.example',
  tokenEnv: 'GATE_TOKEN',
  models: { m: { role: 'default' } },
};

test('an old-shape file is refused with both lines: the move and the missing token', () => {
  withEnv({ GATE_TOKEN: undefined }, () => {
    const lines = configWarnings({
      ai: { provider: 'openai', baseUrl: 'https://old.example/v1', tokenEnv: 'GATE_TOKEN', model: 'gpt', models: { gpt: {} }, roles: { fast: 'gpt' } },
    });
    expect(lines).toContain(FLAT_LINE);
    expect(lines).toContain('config: the default provider (ai.providers.default) is not fully configured — set its baseUrl and the token env (tokenEnv, default GATE_TOKEN); chat/prompt need both');
  });
});

test('a full flat set with its token present refuses on the keys alone', () => {
  withEnv({ GATE_TOKEN: 't' }, () => {
    const lines = configWarnings({
      ai: { provider: 'anthropic', baseUrl: 'https://old.example', tokenEnv: 'GATE_TOKEN', model: 'gpt', models: { gpt: {} }, roles: { fast: 'gpt' } },
    });
    expect(lines).toEqual([FLAT_LINE]);
  });
});

test('a new-shape config with the default tier complete is silent', () => {
  withEnv({ GATE_TOKEN: 't' }, () => {
    expect(configWarnings({ ai: { providers: { one: completeDefault } } })).toEqual([]);
  });
});

test('the default provider with its token missing refuses, naming its id and the resolved env', () => {
  withEnv({ GATE_TOKEN: undefined }, () => {
    expect(configWarnings({ ai: { providers: { one: completeDefault } } })).toEqual([
      'config: the default provider (ai.providers.one) is not fully configured — set its baseUrl and the token env (tokenEnv, default GATE_TOKEN); chat/prompt need both',
    ]);
  });
});

test('no providers at all refuses on the default tier, naming ai.providers.default', () => {
  withEnv({ LLM_TOKEN: undefined, GATE_TOKEN: undefined }, () => {
    expect(configWarnings({})).toEqual([
      'config: the default provider (ai.providers.default) is not fully configured — set its baseUrl and the token env (tokenEnv, default LLM_TOKEN); chat/prompt need both',
    ]);
  });
});

test('a non-default provider missing everything is never a refusal — it is one note', () => {
  withEnv({ GATE_TOKEN: 't' }, () => {
    const ai = { providers: { one: completeDefault, two: { wire: 'openai' } } };
    expect(configWarnings({ ai })).toEqual([]);
    expect(llmConfigNotes(ai, {})).toContain(
      'ai.providers.two is not fully configured — set its baseUrl and the token env (tokenEnv, default LLM_TOKEN); a conversation that names it needs both',
    );
  });
});

test("the marked-default provider's missing endpoint is the gate's line, never a note", () => {
  withEnv({ GATE_TOKEN: undefined }, () => {
    const ai = { providers: { one: { default: true, wire: 'openai', tokenEnv: 'GATE_TOKEN', models: { m: { role: 'default' } } } } };
    expect(configWarnings({ ai })).toEqual([
      'config: the default provider (ai.providers.one) is not fully configured — set its baseUrl and the token env (tokenEnv, default GATE_TOKEN); chat/prompt need both',
    ]);
    expect(llmConfigNotes(ai, {})).toEqual([]);
  });
});

// The resolution seam a spawned daemon lives by (`bun src/cli.ts serve` runs with
// NODE_ENV=production): its whole state — the accepted settings record with it — sits
// inside the environment's XDG_CONFIG_HOME, never beside the person's own files. Under
// bun test the state is the run's own temporary directory instead.
test('a real child resolves its state inside the environment the spawner names', () => {
  expect(hostStateDir({ NODE_ENV: 'production', XDG_CONFIG_HOME: '/x/state' })).toBe('/x/state/flow-assist');
  expect(hostStateDir({ NODE_ENV: 'production', XDG_CONFIG_HOME: '/x/state' })).toBe(configDir({ NODE_ENV: 'production', XDG_CONFIG_HOME: '/x/state' }));
  expect(hostStateDir()).not.toBe(configDir());
});
