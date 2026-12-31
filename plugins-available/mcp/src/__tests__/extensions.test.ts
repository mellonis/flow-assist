// The MCP extensions the plugin negotiates: the wire ids, the defaults, what the client
// declares in each era, what a server's answer narrows that to, and the lines a person's
// `plugins.mcp.extensions` earns.
import { describe, expect, test } from 'bun:test';
import { PROTOCOL_VERSION } from '../client.ts';
import {
  DEFAULT_EXTENSIONS,
  EVENTS_BANNER,
  EXT,
  PROTOCOL_LEGACY,
  PROTOCOL_MODERN,
  cleanExtensions,
  declaredExtensions,
  extensionWarnings,
  supportedExtensions,
} from '../extensions.ts';

const { skills, tasks, events } = EXT;
const all = { skills: true, tasks: true, events: true };

describe('the extension ids, the eras and the defaults', () => {
  test('the ids are the spec\'s, and the protocol versions name the two eras', () => {
    expect(EXT).toEqual({
      skills: 'io.modelcontextprotocol/skills',
      tasks: 'io.modelcontextprotocol/tasks',
      events: 'io.modelcontextprotocol/events',
    });
    expect(PROTOCOL_MODERN).toBe('2026-07-28');
    expect(PROTOCOL_LEGACY).toBe('2025-06-18');
    // The client's own PROTOCOL_VERSION is the legacy era's number.
    expect(PROTOCOL_VERSION).toBe(PROTOCOL_LEGACY);
  });

  test('skills and tasks are on unless turned off; events is opt-in', () => {
    expect(DEFAULT_EXTENSIONS).toEqual({ skills: true, tasks: true, events: false });
  });
});

describe('declaredExtensions', () => {
  test('legacy declares skills alone; tasks and events are modern-only', () => {
    expect(declaredExtensions({ skills: true, tasks: true, events: false }, 'legacy')).toEqual({ [skills]: {} });
    expect(declaredExtensions(all, 'legacy')).toEqual({ [skills]: {} });
    expect(declaredExtensions({ skills: true, tasks: true, events: false }, 'modern')).toEqual({ [skills]: {}, [tasks]: {} });
  });

  test('an extension turned off is not declared; events only when on and modern', () => {
    expect(declaredExtensions({ skills: false, tasks: true, events: false }, 'modern')).toEqual({ [tasks]: {} });
    expect(declaredExtensions({ skills: false, tasks: false, events: false }, 'modern')).toEqual({});
    expect(declaredExtensions({ skills: false, tasks: false, events: true }, 'modern')).toEqual({ [events]: {} });
    expect(declaredExtensions({ skills: false, tasks: false, events: true }, 'legacy')).toEqual({});
  });
});

describe('supportedExtensions', () => {
  test('the intersection of what the client declared and what the server advertised', () => {
    expect(supportedExtensions('modern', all, { [skills]: {}, [tasks]: {}, [events]: {} })).toEqual(['skills', 'tasks', 'events']);
    expect(supportedExtensions('modern', all, { [skills]: {} })).toEqual(['skills']);
    expect(supportedExtensions('modern', all, undefined)).toEqual([]);
    expect(supportedExtensions('modern', all, {})).toEqual([]);
  });

  test('tasks and events are never supported on a legacy connection', () => {
    expect(supportedExtensions('legacy', all, { [skills]: {}, [tasks]: {}, [events]: {} })).toEqual(['skills']);
    expect(supportedExtensions('legacy', { skills: false, tasks: true, events: true }, { [tasks]: {}, [events]: {} })).toEqual([]);
  });

  test('skills is supported on both eras when declared and advertised', () => {
    expect(supportedExtensions('legacy', all, { [skills]: {} })).toEqual(['skills']);
    expect(supportedExtensions('modern', all, { [skills]: {} })).toEqual(['skills']);
  });

  test('an extension the client turned off is not supported, advertised or not', () => {
    expect(supportedExtensions('modern', { skills: false, tasks: true, events: false }, { [skills]: {}, [tasks]: {}, [events]: {} })).toEqual(['tasks']);
    expect(supportedExtensions('legacy', { skills: false, tasks: true, events: false }, { [skills]: {} })).toEqual([]);
  });

  test('the order is fixed: skills, tasks, events — whatever order the server named them', () => {
    expect(supportedExtensions('modern', all, { [events]: {}, [tasks]: {}, [skills]: {} })).toEqual(['skills', 'tasks', 'events']);
    expect(supportedExtensions('modern', all, { [events]: {}, [skills]: {} })).toEqual(['skills', 'events']);
  });
});

describe('the config: cleanExtensions and extensionWarnings', () => {
  test('a boolean enabled keeps it; anything else falls to the default', () => {
    expect(cleanExtensions(undefined)).toEqual(DEFAULT_EXTENSIONS);
    expect(cleanExtensions({})).toEqual(DEFAULT_EXTENSIONS);
    expect(cleanExtensions({ events: { enabled: true } })).toEqual({ skills: true, tasks: true, events: true });
    expect(cleanExtensions({ skills: { enabled: false }, tasks: { enabled: 'no' } })).toEqual({ skills: false, tasks: true, events: false });
    expect(cleanExtensions({ events: 'yes' })).toEqual(DEFAULT_EXTENSIONS);
    expect(cleanExtensions([])).toEqual(DEFAULT_EXTENSIONS);
  });

  test('every value that is not a boolean or not an object is said, naming the default that stands', () => {
    expect(extensionWarnings(undefined)).toEqual([]);
    expect(extensionWarnings({ skills: { enabled: true }, events: { enabled: false } })).toEqual([]);
    expect(extensionWarnings({ tasks: {} })).toEqual([]);
    expect(extensionWarnings({ skills: { enabled: 'yes' } })).toEqual(['extensions.skills.enabled is not a boolean — the default (true) applies']);
    expect(extensionWarnings({ events: { enabled: 1 } })).toEqual(['extensions.events.enabled is not a boolean — the default (false) applies']);
    expect(extensionWarnings({ events: 1 })).toEqual(['extensions.events must be an object — the default (false) applies']);
    expect(extensionWarnings({ skills: { enabled: 'yes' }, tasks: 'on' })).toEqual([
      'extensions.skills.enabled is not a boolean — the default (true) applies',
      'extensions.tasks must be an object — the default (true) applies',
    ]);
    expect(extensionWarnings('on')).toEqual(['extensions must be an object — the defaults apply']);
  });
});

test('the events banner is the spec\'s four lines', () => {
  expect(EVENTS_BANNER.split('\n')).toEqual([
    'Events extension enabled (experimental/Beta).',
    '      SEP-3415 is Final, but the extension is in Beta and its wire format',
    '      may change in a minor release. Requires MCP protocol 2026-07-28.',
    '      A cursor the server rejects is dropped and the subscription starts over.',
  ]);
});
