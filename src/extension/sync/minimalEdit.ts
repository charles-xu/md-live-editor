/**
 * Smallest single-range text replacement.
 *
 * Semantics follow concretios/markdown-for-humans (MIT) `src/editor/minimalTextEdit.ts`:
 * bound the replacement by the shared prefix/suffix, then EXPAND the range
 * outwards until neither endpoint splits a CRLF delimiter or a UTF-16 surrogate
 * pair. Expanding outwards (never inwards) keeps the invariant
 * `source.slice(0,start) + text + source.slice(end) === target` exact, so the
 * write can never corrupt the document.
 */

export interface MinimalTextReplacement {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly text: string;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
function splitsSurrogatePair(value: string, offset: number): boolean {
  return (
    offset > 0 &&
    offset < value.length &&
    isHighSurrogate(value.charCodeAt(offset - 1)) &&
    isLowSurrogate(value.charCodeAt(offset))
  );
}
function splitsCrLf(value: string, offset: number): boolean {
  return offset > 0 && offset < value.length && value[offset - 1] === '\r' && value[offset] === '\n';
}
function isSafeBoundary(value: string, offset: number): boolean {
  return !splitsSurrogatePair(value, offset) && !splitsCrLf(value, offset);
}

export function computeMinimalTextReplacement(
  source: string,
  target: string
): MinimalTextReplacement | null {
  if (source === target) return null;

  const sharedLimit = Math.min(source.length, target.length);

  let prefix = 0;
  while (prefix < sharedLimit && source[prefix] === target[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < sharedLimit - prefix &&
    source[source.length - 1 - suffix] === target[target.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  let start = prefix;
  let end = source.length - suffix;

  while (start > 0 && !isSafeBoundary(source, start)) start -= 1;
  while (end < source.length && !isSafeBoundary(source, end)) end += 1;

  if (start > end) return { startOffset: 0, endOffset: source.length, text: target };

  const textEnd = target.length - (source.length - end);
  return { startOffset: start, endOffset: end, text: target.slice(start, Math.max(start, textEnd)) };
}

/** Apply a replacement; exported for tests. */
export function applyReplacement(source: string, r: MinimalTextReplacement): string {
  return source.slice(0, r.startOffset) + r.text + source.slice(r.endOffset);
}
