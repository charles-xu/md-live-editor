/**
 * Structured selection ranges, as pure functions over a block's text.
 *
 * Kept DOM-free so `node --test` can pin the boundary rules - especially the
 * Chinese ones, which are where a naive implementation fails.
 *
 * Word boundaries use `Intl.Segmenter` when available (Chromium in a VS Code
 * webview has it). Falling back to a `[\\p{L}\\p{N}_]+` regex would treat a
 * whole Chinese clause as ONE word, so `Ctrl+D` on 「数据库」 would select
 * the entire sentence - the classic mistake in CJK-aware editors.
 */

export interface Range {
  from: number;
  to: number;
}

/** Sentence terminators, CJK and Latin. */
const SENTENCE_END = /[。！？；…?!;]+["'”’）)]*|\.+["')\]]*/g;

let segmenter: Intl.Segmenter | undefined;
let segmenterTried = false;

function getSegmenter(): Intl.Segmenter | undefined {
  if (segmenterTried) return segmenter;
  segmenterTried = true;
  const ctor = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (typeof ctor === 'function') {
    try {
      segmenter = new ctor(undefined, { granularity: 'word' });
    } catch {
      segmenter = undefined;
    }
  }
  return segmenter;
}

/** Test hook: force the fallback path. */
export function resetSegmenterCache(): void {
  segmenterTried = false;
  segmenter = undefined;
}

function isWordChar(char: string): boolean {
  return /[\p{L}\p{N}_]/u.test(char);
}

/**
 * Latin fallback: expand over letters/digits, or take a single non-word
 * character so the command always selects something.
 */
function regexWordRange(text: string, offset: number): Range {
  const at = Math.max(0, Math.min(offset, text.length - 1));
  if (text.length === 0 || !isWordChar(text[at] ?? '')) {
    const start = Math.min(at, text.length);
    return { from: start, to: Math.min(start + 1, text.length) };
  }
  let from = at;
  let to = at;
  while (from > 0 && isWordChar(text[from - 1] ?? '')) from -= 1;
  while (to < text.length && isWordChar(text[to] ?? '')) to += 1;
  return { from, to };
}

/**
 * The word containing (or adjacent to) `offset`.
 *
 * Priority, which is what makes `Ctrl+D` feel right:
 *   1. the word the caret is inside;
 *   2. the word ENDING at the caret - the one the reader just typed;
 *   3. the word STARTING at the caret;
 *   4. the punctuation/space under the caret, so the command always does
 *      something (a no-op key feels broken).
 */
export function wordRange(text: string, offset: number): Range {
  const segmenterInstance = getSegmenter();
  if (!segmenterInstance) return regexWordRange(text, offset);

  const clamped = Math.max(0, Math.min(offset, text.length));
  let endingHere: Range | null = null;
  let startingHere: Range | null = null;
  let nonWordHere: Range | null = null;

  for (const part of segmenterInstance.segment(text)) {
    const from = part.index;
    const to = part.index + part.segment.length;
    if (part.isWordLike) {
      if (clamped > from && clamped <= to) return { from, to };
      if (clamped === to && !endingHere) endingHere = { from, to };
      if (clamped === from && !startingHere) startingHere = { from, to };
    } else if (clamped > from && clamped <= to && !nonWordHere) {
      nonWordHere = { from, to };
    }
  }

  return endingHere ?? startingHere ?? nonWordHere ?? regexWordRange(text, offset);
}

/**
 * The sentence containing `offset`. Terminators and their trailing quotes or
 * brackets belong to the sentence; the whitespace after them does not.
 */
export function sentenceRange(text: string, offset: number): Range {
  if (text.length === 0) return { from: 0, to: 0 };
  const clamped = Math.max(0, Math.min(offset, text.length));

  const boundaries: number[] = [];
  SENTENCE_END.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SENTENCE_END.exec(text)) !== null) {
    boundaries.push(match.index + match[0].length);
  }
  if (boundaries.length === 0) return { from: 0, to: text.length };

  let start = 0;
  for (const boundary of boundaries) {
    if (boundary >= clamped) {
      // Skip leading whitespace so the selection starts on real content.
      while (start < text.length && /\s/.test(text[start] ?? '')) start += 1;
      return { from: start, to: Math.max(boundary, start) };
    }
    start = boundary;
  }
  // Caret is past the last terminator: select the trailing fragment, or the
  // last sentence when the tail is only whitespace.
  const tail = text.slice(start).trim();
  if (tail.length === 0 && boundaries.length >= 2) {
    return { from: boundaries[boundaries.length - 2] ?? 0, to: boundaries[boundaries.length - 1] ?? text.length };
  }
  let from = start;
  while (from < text.length && /\s/.test(text[from] ?? '')) from += 1;
  return { from, to: text.length };
}

/** The whole block. */
export function blockRange(text: string): Range {
  return { from: 0, to: text.length };
}

/**
 * Grow a selection to `target`. Repeated presses escalate instead of
 * collapsing back to one character.
 */
export function grown(current: Range, target: Range): Range {
  if (target.from <= current.from && target.to >= current.to) return target;
  // Target sits inside the current selection: extend to the next unit by
  // taking the wider of "extend right" and "extend left".
  return {
    from: Math.min(current.from, target.from),
    to: Math.max(current.to, target.to),
  };
}

/** True when the selection already covers `range` exactly. */
export function covers(selection: Range, range: Range): boolean {
  return selection.from <= range.from && selection.to >= range.to && selection.from !== selection.to;
}
