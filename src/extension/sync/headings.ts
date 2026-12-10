/**
 * Heading extraction, shared by the outline tree view and the `[toc]` preview.
 *
 * Kept free of the `vscode` import so `node --test` can exercise it directly -
 * the outline's correctness (fence skipping, setext, empty headings) is exactly
 * the kind of thing that silently breaks on someone else's document.
 */

export interface Heading {
  level: number;
  text: string;
  /** 0-based line index of the heading source line. */
  line: number;
}

const ATX = /^ {0,3}(#{1,6})(\s+(.*?))?\s*#*\s*$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-{2,})\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Headings in document order. Fenced code is skipped, setext headings are
 * recognised, and an empty heading keeps its slot so line numbers stay usable
 * for reveal.
 */
export function extractHeadings(markdown: string): Heading[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const headings: Heading[] = [];
  let fenceMarker: string | null = null;
  let fenceLength = 0;

  // YAML front matter is not content: its closing `---` would otherwise read as
  // a setext underline and invent a heading out of `title: PRD`.
  let start = 0;
  if (/^ {0,3}---[ \t]*$/.test(lines[0] ?? '')) {
    for (let index = 1; index < lines.length; index += 1) {
      if (/^ {0,3}(---|\.\.\.)[ \t]*$/.test(lines[index])) {
        start = index + 1;
        break;
      }
    }
  }

  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    const fence = FENCE.exec(line);

    if (fenceMarker !== null) {
      const closing = new RegExp(`^ {0,3}${fenceMarker}{${fenceLength},}\\s*$`).test(line);
      if (closing) fenceMarker = null;
      continue;
    }
    if (fence) {
      fenceMarker = fence[1][0];
      fenceLength = fence[1].length;
      continue;
    }

    const atx = ATX.exec(line);
    if (atx) {
      headings.push({ level: atx[1].length, text: (atx[3] ?? '').trim(), line: index });
      continue;
    }

    const underline = SETEXT_UNDERLINE.exec(line);
    if (!underline || index <= start) continue;
    const previous = lines[index - 1];
    if (previous.trim().length === 0) continue;
    if (ATX.test(previous) || FENCE.test(previous) || SETEXT_UNDERLINE.test(previous)) continue;
    if (headings.some(heading => heading.line === index - 1)) continue;
    // `---` directly under text is a setext H2; a bare `---` after a blank line
    // is a thematic break, already excluded because the previous line is empty.
    headings.push({
      level: underline[1][0] === '=' ? 1 : 2,
      text: previous.trim(),
      line: index - 1,
    });
  }

  return headings;
}

/**
 * Nest a flat heading list by level.
 *
 * Rules that matter on real documents:
 *   - skipped levels (`# ` then `### `) must still nest under the nearest
 *     shallower ancestor, not float up as a root;
 *   - a document that starts at `##` has no H1 at all, so its first heading is
 *     a root;
 *   - two `#` headings are siblings, never parent and child.
 */
export interface HeadingNode {
  heading: Heading;
  children: HeadingNode[];
}

export function buildHeadingTree(headings: Heading[]): HeadingNode[] {
  const roots: HeadingNode[] = [];
  const stack: HeadingNode[] = [];

  for (const heading of headings) {
    const node: HeadingNode = { heading, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].heading.level >= heading.level) {
      stack.pop();
    }
    if (stack.length === 0) roots.push(node);
    else stack[stack.length - 1].children.push(node);
    stack.push(node);
  }

  return roots;
}

/**
 * The heading whose section contains `line` (0-based source line): the last
 * heading at or before it, in document order.
 *
 * The outline uses this to follow the editor - "which chapter am I in" is the
 * last heading that started above the line the user is looking at. A document
 * whose first heading is on line 10 has NO current heading for lines 0-9, and
 * that is the honest answer (undefined), not "the first chapter".
 */
export function headingNodeAtLine(roots: HeadingNode[], line: number): HeadingNode | undefined {
  let match: HeadingNode | undefined;
  // Pre-order traversal IS document order for this tree, so the first heading
  // past `line` ends the search at every level.
  const walk = (nodes: HeadingNode[]): void => {
    for (const node of nodes) {
      if (node.heading.line > line) return;
      match = node;
      walk(node.children);
    }
  };
  walk(roots);
  return match;
}

/** GitHub-style anchor slug; CJK is preserved, which matters for Chinese specs. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

/**
 * A heading's text as a READER should see it: CommonMark backslash escapes
 * resolved.
 *
 * `## 1\. 范围` is how you write a heading that starts with a digit and a dot
 * without it becoming an ordered-list item, and `## \# 号` how you write a
 * literal `#`. The rich view shows `1. 范围` and `# 号`; the outline showed
 * `1\. 范围`, so the same heading read two different ways in one window - the
 * user's complaint is exactly that (2026-12-08).
 *
 * Display only. `Heading.text` stays the RAW source line: the `[toc]` anchor
 * slug, the "already numbered" check in `numbering.ts` and the outline's
 * identity comparison are all about the bytes in the file, and unescaping
 * those would change what gets written.
 *
 * Scope: backslash escapes only. CommonMark also resolves character references
 * (`&amp;`), but they are vanishingly rare in headings and decoding them needs
 * the full entity table - half a table would be worse than none. `revealHeading`
 * is unaffected either way: `normalizeForAnchor` strips the backslash and the
 * escaped character alike, so raw and unescaped normalise to the same key.
 */
export function unescapeHeadingText(text: string): string {
  // CommonMark: a backslash escapes ASCII punctuation, and before anything else
  // (a space, a letter, a CJK character) it is a literal backslash. That is why
  // the pattern is an explicit punctuation class rather than `\\(.)` - the
  // latter would turn `C:\Users` into `C:Users`.
  return text.replace(/\\([!-\/:-@\[-`{-~])/g, '$1');
}
