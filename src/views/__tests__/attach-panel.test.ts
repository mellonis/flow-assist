import { afterEach, expect, test } from 'bun:test';
import { cellWidth } from '../../cells.js';
import { buildSecretSet, setActiveSecrets } from '../../assistant/secrets.js';
import type { ImageBrief } from '../../assistant/images.js';
import { attachPanelRows } from '../attach-panel.js';

const briefs: readonly ImageBrief[] = [
  { n: 1, name: 'shot.png', width: 1000, height: 750 },
  { n: 2, name: 'error.png' },
];

afterEach(() => { setActiveSecrets(null); });

test('no token named in the field — no rows', () => {
  expect(attachPanelRows('hello', briefs, { expanded: false, cap: '^t', wrap: 60 })).toEqual([]);
  expect(attachPanelRows('hello', [], { expanded: true, cap: '^t', wrap: 60 })).toEqual([]);
});

test('the collapsed line names the files with their numbers, once each, ascending', () => {
  const rows = attachPanelRows('[Image #1] [Image #1] [Image #2] look', briefs, { expanded: false, cap: '^t', wrap: 80 });
  expect(rows.map((r) => r.map((s) => s.text).join(''))).toEqual(['▣ 2 — #1 shot.png, #2 error.png   ^t more']);
  expect(rows[0]![1]).toEqual({ text: '2 — ', tone: 'text' });
  expect(rows[0]![2]).toEqual({ text: '#1', tone: 'accent' });
});

test('expanded rows spell the token as the field does, with the name and the size', () => {
  const rows = attachPanelRows('[Image #2] [Image #1] look', briefs, { expanded: true, cap: '^t', wrap: 80 });
  expect(rows.map((r) => r.map((s) => s.text).join(''))).toEqual([
    '▣ [Image #1] shot.png · 1000×750   ^t less',
    '▣ [Image #2] error.png',
  ]);
});

test('an unbound key draws no suffix', () => {
  expect(attachPanelRows('[Image #1]', briefs, { expanded: false, cap: '', wrap: 60 })[0]!.at(-1)!.text).toBe(' shot.png');
});

test('a token with no brief is not listed', () => {
  expect(attachPanelRows('[Image #9] look', briefs, { expanded: false, cap: '^t', wrap: 60 })).toEqual([]);
});

test('a secret-looking name is drawn redacted', () => {
  setActiveSecrets(buildSecretSet({}, { PANEL_TOKEN: 'sk-live-0123456789abcdef' }));
  const rows = attachPanelRows('[Image #1]', [{ n: 1, name: 'sk-live-0123456789abcdef-shot.png' }], { expanded: true, cap: '', wrap: 80 });
  expect(rows[0]!.map((s) => s.text).join('')).not.toContain('sk-live-0123456789abcdef');
});

test('a narrow wrap drops the suffix and the size first and cuts the name per cluster', () => {
  const rows = attachPanelRows('[Image #1]', [{ n: 1, name: 'a-very-long-screenshot-name.png', width: 100, height: 100 }],
    { expanded: true, cap: '^t', wrap: 20 });
  const text = rows[0]!.map((s) => s.text).join('');
  expect(text.endsWith('…')).toBe(true);
  expect(cellWidth(text)).toBeLessThanOrEqual(20);
});

test('a wide name is cut by cells, never pushing the row past the wrap', () => {
  const rows = attachPanelRows('[Image #1]', [{ n: 1, name: 'スクリーンショット.png' }], { expanded: true, cap: '', wrap: 16 });
  for (const row of rows) expect(cellWidth(row.map((s) => s.text).join(''))).toBeLessThanOrEqual(16);
});
