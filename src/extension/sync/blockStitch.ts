/**
 * Block-level stitching — the piece that makes "only the blocks you edited
 * change" actually true.
 *
 * Why whole-document comparison is not enough: a rich-text serializer has its
 * own idea of spacing, so `serialize(parse(src))` is content-equivalent but
 * almost never blank-line-equivalent. Comparing the two documents as a whole
 * therefore reports "real edit" on the first save and rewrites the entire file.
 * Measured: 6/6 realistic documents (including a Chinese spec with a table)
 * came out `suppress=false` in preserve mode before this module existed.
 *
 * The fix is to stop comparing documents and start comparing BLOCKS:
 *   1. split both sides into top-level blocks by source line range;
 *   2. pair them by position;
 *   3. keep the ORIGINAL bytes of every block that still renders identically;
 *   4. reassemble with the ORIGINAL inter-block gaps.
 *
 * Anything that does not pair up cleanly falls back to the plain write, which
 * is the safe direction: diff noise instead of silent data loss.
 */
import MarkdownIt from 'markdown-it';
import { isRenderEquivalent } from './astEquivalent';

const md = new MarkdownIt({ html: true, linkify: false });

export interface Block {
  /** Inclusive start line, exclusive end line. */
  start: number;
  end: number;
  text: string;
}

/** Top-level blocks of a Markdown source, in document order. */
export function topLevelBlocks(source: string): Block[] {
  const lines = source.split('\n');
  const tokens = md.parse(source, {});
  const blocks: Block[] = [];
  let depth = 0;
  let current: { start: number; end: number } | null = null;

  const flush = (): void => {
    if (!current) return;
    const { start, end } = current;
    blocks.push({ start, end, text: lines.slice(start, end).join('\n') });
    current = null;
  };

  for (const token of tokens) {
    const openedAt = depth;
    depth += token.nesting;

    if (token.map) {
      if (openedAt === 0 && !current) current = { start: token.map[0], end: token.map[1] };
      if (current) current.end = Math.max(current.end, token.map[1]);
    }
    if (current && depth <= 0) flush();
  }
  flush();

  // Drop degenerate zero-height blocks so pairing stays meaningful.
  return blocks.filter(block => block.text.trim().length > 0 || block.end > block.start);
}

export interface StitchResult {
  text: string;
  /** Indices of `incoming` blocks whose serialization was accepted. */
  changed: number[];
  /** True when the shapes did not pair up and the caller must write `incoming`. */
  fellBack: boolean;
}

/**
 * Rebuild `incoming` (the serializer's output) on top of `original`, keeping the
 * original bytes of every block that still renders the same.
 */
export function stitchPreservingUneditedBlocks(original: string, incoming: string): StitchResult {
  const originalBlocks = topLevelBlocks(original);
  const incomingBlocks = topLevelBlocks(incoming);

  if (originalBlocks.length !== incomingBlocks.length) {
    return { text: incoming, changed: incomingBlocks.map((_, index) => index), fellBack: true };
  }

  const lines = original.split('\n');
  const out: string[] = [];
  const changed: number[] = [];
  let cursor = 0;

  for (let index = 0; index < originalBlocks.length; index += 1) {
    const before = originalBlocks[index];
    const after = incomingBlocks[index];

    // Everything before this block - blank lines, or the document's leading
    // whitespace - belongs to the user, not to the serializer.
    out.push(...lines.slice(cursor, before.start));
    cursor = before.end;

    if (before.text === after.text || isRenderEquivalent(after.text, before.text)) {
      out.push(before.text);
      continue;
    }
    changed.push(index);
    out.push(after.text);
  }

  out.push(...lines.slice(cursor));
  return { text: out.join('\n'), changed, fellBack: false };
}
