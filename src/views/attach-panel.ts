// The rows of the attachment panel under the chat field — what each `[Image #N]` token
// in the message being composed stands for. Pure: the rows arrive pre-cut to `wrap`
// cells, a name is redacted before it lands in a span, and nothing here reads the app.

import { imageToken, imagesNamed, type ImageBrief } from '../assistant/images.js';
import { redactSecrets } from '../assistant/secrets.js';
import { cellWidth, cutStep } from '../cells.js';

// One piece of a panel row: its text and its tone. `accent` is the token anchors —
// `▣ ` and `#n` and the spelled token; `text` is the names and the count; `dim` is the
// size and the keycap suffix.
export type PanelSpan = { text: string; tone: 'accent' | 'text' | 'dim' };

// One row, cut to `wrap` cells without wrapping: the keycap suffix goes first when the
// row does not fit, then the size, and what still exceeds is cut from the tail of the
// content — whole clusters only, the cut's `…` at the end. Later spans do not survive
// the cut: it removes the row's tail.
function fitRow(content: PanelSpan[], size: PanelSpan | undefined, suffix: PanelSpan | undefined, wrap: number): PanelSpan[] {
  const width = (row: readonly PanelSpan[]) => row.reduce((w, s) => w + cellWidth(s.text), 0);
  const assemble = () => [...content, ...(size ? [size] : []), ...(suffix ? [suffix] : [])];
  if (width(assemble()) > wrap && suffix) suffix = undefined;
  if (width(assemble()) > wrap && size) size = undefined;
  let row = assemble();
  if (width(row) > wrap) {
    const kept: PanelSpan[] = [];
    for (const span of content) {
      const before = width(kept);
      const room = wrap - before;
      if (cellWidth(span.text) > room) {
        kept.push({ ...span, text: cutStep(span.text, room) });
        break;
      }
      kept.push(span);
    }
    content = kept;
    row = assemble();
  }
  return row;
}

// What the panel draws for the message `input` is about to send: the named attachments
// only, each once, in ascending token order. Collapsed is one line naming every file
// with its number; expanded is one row per file, each spelling the token as the field
// does. `cap` is the key's drawn glyph — with none bound, no suffix is drawn.
export function attachPanelRows(
  input: string,
  briefs: readonly ImageBrief[],
  opts: { expanded: boolean; cap: string; wrap: number },
): PanelSpan[][] {
  const { expanded, cap, wrap } = opts;
  const byNumber = new Map<number, ImageBrief>();
  for (const b of briefs) if (!byNumber.has(b.n)) byNumber.set(b.n, b);
  const named = [...new Set(imagesNamed(input, new Set(byNumber.keys())))].sort((a, b) => a - b);
  if (!named.length) return [];
  const listed = named.map((n) => byNumber.get(n)!);
  const name = (b: ImageBrief) => ` ${redactSecrets(b.name)}`;

  if (!expanded) {
    const content: PanelSpan[] = [
      { text: '▣ ', tone: 'accent' },
      { text: `${listed.length} — `, tone: 'text' },
    ];
    listed.forEach((b, i) => {
      if (i) content.push({ text: ', ', tone: 'text' });
      content.push({ text: `#${b.n}`, tone: 'accent' }, { text: name(b), tone: 'text' });
    });
    return [fitRow(content, undefined, cap ? { text: `   ${cap} more`, tone: 'dim' } : undefined, wrap)];
  }

  return listed.map((b, i) => fitRow(
    [
      { text: '▣ ', tone: 'accent' },
      { text: imageToken(b.n), tone: 'accent' },
      { text: name(b), tone: 'text' },
    ],
    b.width !== undefined && b.height !== undefined ? { text: ` · ${b.width}×${b.height}`, tone: 'dim' } : undefined,
    cap && i === 0 ? { text: `   ${cap} less`, tone: 'dim' } : undefined,
    wrap,
  ));
}
