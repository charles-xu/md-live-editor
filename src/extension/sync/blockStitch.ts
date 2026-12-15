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
 * How many EMPTY PARAGRAPHS a gap of `lines` blank lines between two blocks
 * stands for.
 *
 * A rich-text document stores blank lines as empty paragraph nodes, and the
 * serializer turns each one back into two newlines. So a gap of `g` lines is
 * `g <= 1 ? 0 : floor((g - 1) / 2)` empty nodes: 1-2 lines = paragraph
 * boundary only, 3-4 = one empty paragraph, 5-6 = two, and so on. Measured on
 * the real serializer (see `test/blankLineLayout.test.mjs`).
 *
 * The `- 1` is the line terminator of the block above; it is not a blank line.
 * Regions with no block on one side (the top and the end of the document) have
 * no such terminator and use `edgeBlankLineLevel` instead.
 *
 * This is the unit blank-line edits are made in - the user adds or deletes an
 * empty paragraph, not a single newline - which is why two gaps belong to the
 * same "layout" exactly when their node counts agree.
 */
export function blankLineLevel(lines: number): number {
  return lines <= 1 ? 0 : Math.floor((lines - 1) / 2);
}

/**
 * Same idea for the regions above the first block and below the last one.
 *
 * There is no neighbouring block to terminate a line, so both newlines of an
 * empty paragraph are counted: 0-1 trailing newlines = no empty paragraph,
 * 2-3 = one, 4-5 = two. Measured: `"A\n\nB\n\n"` has one trailing empty
 * paragraph and `"A\n\nB\n\n\n\n"` has two.
 */
export function edgeBlankLineLevel(lines: number): number {
  return Math.max(0, Math.floor(lines / 2));
}

/**
 * Rebuild `incoming` (the serializer's output) on top of `original`, keeping the
 * original bytes of every block that still renders the same.
 *
 * The gaps BETWEEN blocks get one extra rule, because the serializer cannot be
 * trusted about them: a rich-text schema has no notion of how many blank lines
 * separated two blocks, so its output is always its own canonical spacing. Two
 * different jobs hide in that one fact:
 *
 *   - unedited text still has to come out byte-identical, or every save dirties
 *     files with pure diff noise (the reason this module exists);
 *   - an EDITED blank line has to reach the file, or the edit silently vanishes.
 *
 * The old code only did the first half (it always kept the original gap), which
 * is why deleting an empty paragraph produced no dirty buffer at all and the
 * blank lines were still there after Ctrl+S. Measured before this rule:
 * "A / blank x3 / B" with its empty paragraph deleted came back byte-for-byte
 * unchanged.
 *
 * The rule now: keep the original gap when the serializer's gap stands for the
 * same number of empty paragraphs (`blankLineLevel`); take the serializer's gap
 * when it does not, which can only mean the user changed the blank lines. This
 * also keeps the table padding quiet - the serializer adds its own blank lines
 * around tables, but `vOf(1)=0, vOf(2)=0` and `vOf(3)=1, vOf(4)=1`, so the
 * original spacing is kept and no diff noise appears. The same rule covers the
 * regions above the first block and below the last one.
 */
export function stitchPreservingUneditedBlocks(original: string, incoming: string): StitchResult {
  const originalBlocks = topLevelBlocks(original);
  const incomingBlocks = topLevelBlocks(incoming);

  if (originalBlocks.length !== incomingBlocks.length) {
    return { text: incoming, changed: incomingBlocks.map((_, index) => index), fellBack: true };
  }

  // A file of nothing but blank lines has no blocks to anchor a layout to, and
  // its line count cannot be compared the same way (there is no block above the
  // first region to terminate a line). Keep the bytes as they are: the
  // serializer has nothing to say about this document, and inventing a rewrite
  // would put diff noise in a file the user did not edit.
  if (originalBlocks.length === 0) {
    return { text: original, changed: [], fellBack: false };
  }

  const lines = original.split('\n');
  const incomingLines = incoming.split('\n');
  const out: string[] = [];
  const changed: number[] = [];
  // Two cursors, not one: the gap may be taken from either side, so the
  // "already consumed" position has to be tracked per document.
  let cursor = 0;
  let incomingCursor = 0;

  /**
   * Emit the region in front of block `index` from whichever side owns it, and
   * advance BOTH cursors to the start of that block.
   *
   * `levelOf` is what makes the two sides comparable: the number of empty
   * paragraphs the region stands for. Equal levels = untouched layout, keep the
   * original bytes; different levels = the user added or removed an empty
   * paragraph, so the serializer's version is the edit.
   */
  const emitGap = (index: number, levelOf: (n: number) => number): void => {
    const before = originalBlocks[index];
    const after = incomingBlocks[index];
    const originalGap = before.start - cursor;
    const incomingGap = after.start - incomingCursor;
    if (levelOf(originalGap) === levelOf(incomingGap)) {
      out.push(...lines.slice(cursor, before.start));
    } else {
      out.push(...incomingLines.slice(incomingCursor, after.start));
    }
    cursor = before.start;
    incomingCursor = after.start;
  };

  for (let index = 0; index < originalBlocks.length; index += 1) {
    const before = originalBlocks[index];
    const after = incomingBlocks[index];

    // The region above the FIRST block has no block on the upper side to
    // terminate a line, so its newlines count differently.
    emitGap(index, index === 0 ? edgeBlankLineLevel : blankLineLevel);
    cursor = before.end;
    incomingCursor = after.end;

    if (before.text === after.text || isRenderEquivalent(after.text, before.text)) {
      out.push(before.text);
      continue;
    }
    changed.push(index);
    out.push(after.text);
  }

  // Trailing region: the last block's terminating newline plus any empty
  // paragraphs after it. Always the file's bytes - and this one is a real
  // limitation, not an oversight.
  //
  // The renderer's document is the only place that knows whether a trailing
  // empty paragraph exists, and the edit message carries text, not nodes. The
  // text cannot tell the two apart: the serializer pads a trailing "\n\n" after
  // a quote or a table just as it does for an empty paragraph the user added.
  // Measured: `"> 说明：这是一个引用块\n"` comes back as `"…引用块\n\n"` with
  // nothing edited, which is byte-identical to what adding an empty paragraph
  // at the end produces. Guessing "user edit" there dirties every document
  // ending in a quote or a table; guessing "padding" only loses a trailing
  // blank line. The second failure is the smaller one, so it wins.
  out.push(...lines.slice(cursor));
  return { text: out.join('\n'), changed, fellBack: false };
}
