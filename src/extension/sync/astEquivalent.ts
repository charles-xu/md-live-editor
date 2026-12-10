/**
 * "Did the rendered document actually change?"
 *
 * A WYSIWYG round-trip (parse -> ProseMirror -> re-serialize) rewrites
 * lint-clean source into the serializer's canonical style: bullet markers
 * `*`/`+` collapse to `-`, ordered lists renumber, soft-wrapped lines fold,
 * indentation changes. None of that changes what a reader sees; it only creates
 * noisy diffs. When the two strings are render-equivalent we suppress the write
 * and keep the original bytes.
 *
 * Fail-closed: anything we cannot prove equivalent is written through. A
 * false negative costs diff noise; a false positive would silently drop an edit.
 */

import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: true, linkify: false });

/** Collapse whitespace runs, but never inside <pre>/<code> where it is meaningful. */
export function normalizeRenderedHtml(html: string): string {
  const parts = html.split(/(<\/?(?:pre|code)\b[^>]*>[\s\S]*?<\/(?:pre|code)>)/gi);
  return parts
    .map((part, index) =>
      index % 2 === 1 ? part.replace(/[ \t]+\n/g, '\n').trim() : part.replace(/\s+/g, ' ')
    )
    .join('')
    .trim();
}

/**
 * Source-exact contexts that contain raw HTML.
 *
 * markdown-it keeps an HTML block in one token but splits inline HTML tags from
 * the text they affect, so the whole parent `inline` token is kept. CSS such as
 * `white-space: pre` can make collapsed whitespace significant, and whitespace
 * normalization must not be allowed to erase that.
 */
export function rawHtmlContexts(markdown: string): string[] {
  if (!markdown.includes('<')) return [];
  const contexts: string[] = [];
  for (const token of md.parse(markdown, {})) {
    if (token.type === 'html_block') {
      contexts.push(token.content);
      continue;
    }
    if (token.type === 'inline' && token.children?.some(child => child.type === 'html_inline')) {
      contexts.push(token.content);
    }
  }
  return contexts;
}

function hasSameRawHtmlContexts(a: string, b: string): boolean {
  const ca = rawHtmlContexts(a);
  const cb = rawHtmlContexts(b);
  return ca.length === cb.length && ca.every((context, index) => context === cb[index]);
}

/**
 * Blank-line layout signature: the sequence of newline-run lengths in document
 * order. Rendered HTML does not encode blank-line counts, so render-equivalence
 * alone would swallow a deliberate "add a blank line here" edit.
 *
 * CRLF is normalized first: "\r\n\r\n" would otherwise read as two runs of one
 * newline instead of one run of two.
 */
export function blankLineLayoutSignature(source: string): string {
  return (source.replace(/\r\n/g, '\n').match(/\n+/g) ?? []).map(run => run.length).join(',');
}

export function hasSameBlankLineLayout(a: string, b: string): boolean {
  return blankLineLayoutSignature(a) === blankLineLayoutSignature(b);
}

export function isRenderEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    const renderedA = md.render(a);
    const renderedB = md.render(b);
    // Exact match before any normalization is the strongest proof: nothing was
    // collapsed away, so a tag the serializer converts to equivalent native
    // syntax cannot be mistaken for a real edit because its token count changed.
    if (renderedA === renderedB) return true;
    if (!hasSameRawHtmlContexts(a, b)) return false;
    return normalizeRenderedHtml(renderedA) === normalizeRenderedHtml(renderedB);
  } catch {
    return false;
  }
}

export type BlankLineMode = 'preserve' | 'normalize';

/**
 * Single decision point used by the provider.
 * `true` means: do not touch the file, the round-trip was cosmetic.
 */
export function shouldSuppressWriteback(
  incoming: string,
  current: string,
  mode: BlankLineMode
): boolean {
  if (incoming === current) return true;
  if (!isRenderEquivalent(incoming, current)) return false;
  return mode === 'normalize' || hasSameBlankLineLayout(incoming, current);
}

/** Collapse runs of blank lines outside fenced code, used when mode = normalize. */
export function stripExtraBlankLines(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let fenceMarker: string | null = null;
  let blankRun = 0;

  for (const line of lines) {
    const fence = /^\s*([`~]{3,})\s*\S*.*$/.exec(line);
    if (fence && (!fenceMarker || line.trim().startsWith(fenceMarker))) {
      fenceMarker = fenceMarker === null ? fence[1][0] : null;
      out.push(line);
      blankRun = 0;
      continue;
    }
    if (fenceMarker !== null) {
      out.push(line);
      continue;
    }
    if (line.trim() === '') {
      blankRun += 1;
      if (blankRun <= 1) out.push('');
    } else {
      blankRun = 0;
      out.push(line);
    }
  }

  while (out.length > 0 && out[0].trim() === '') out.shift();
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  const endsWithNewline = /\r?\n$/.test(markdown);
  const normalized = out.join('\n');
  return endsWithNewline ? `${normalized}\n` : normalized;
}
