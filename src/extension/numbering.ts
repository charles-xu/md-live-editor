/**
 * Chapter numbering for DOCX export: `1`, `1.1`, `1.1.1`.
 *
 * Design choice, and why:
 *
 * The bundled docx pipeline's convention is that section numbers live IN THE
 * HEADING TEXT (`## 6.9 数据备份流程`), and its reference template deliberately
 * turns OFF Heading auto-numbering so Word does not add a second set. Typora's
 * "Auto Numbering" behaves the same way - the docs say the numbers "are part of
 * the Markdown, they appear in exports and in other editors".
 *
 * So numbering is applied to a TEMPORARY copy of the markdown at export time.
 * The user's .md file is never rewritten, and Word shows real numbers.
 * Word-side multilevel numbering (numbering.xml + numPr on Heading styles) was
 * deliberately not chosen: it would double-number against any template that
 * already carries numbering, which is the common case for a corporate spec.
 *
 * Rules mirrored from Typora:
 *   - levels count from the document's SHALLOWEST heading, so a spec that starts
 *     at `##` still gets `1`, `1.1`;
 *   - a skipped level writes 0 (`1` then `3` -> `1`, `1.0.1`);
 *   - the leading H1 that sits before any other heading is the document title
 *     and is not numbered;
 *   - headings inside a quote or list are not top-level headings, so they are
 *     not numbered.
 */
import type { Heading } from './sync/headings';

/** A leading number the reader already put there. */
const LEADING_NUMBER =
  /^(?:\d+(?:[.．]\d+)*[.．]?\s+|(?:第\s*[0-9一二三四五六七八九十百]+\s*[章节篇部])\s*|[（(]\s*\d+\s*[)）]\s*|[0-9一二三四五六七八九十]+[、.．]\s*)/;

export type NumberingMode = 'off' | 'auto';

export interface NumberingResult {
  /** The markdown to hand to the exporter. */
  markdown: string;
  numbered: number;
  /** Headings left alone because they already carry a number. */
  alreadyNumbered: number;
  /** The document title H1, when one was detected and skipped. */
  titleSkipped: boolean;
  /** id-free preview of what was applied, for the confirmation dialog. */
  preview: Array<{ line: number; before: string; after: string }>;
  changed: boolean;
}

export function hasLeadingNumber(text: string): boolean {
  return LEADING_NUMBER.test(text.trim());
}

/**
 * Compute the number for each heading.
 * Returns null for entries that must not receive a number.
 */
export function computeNumbers(headings: Heading[]): Array<string | null> {
  if (headings.length === 0) return [];

  /**
   * The document title: an H1 that is the ONLY H1 in the document. When H1
   * appears more than once it is a chapter level, not a title - numbering it
   * away would turn `# 1 范围` … `# 2 附录` into `0.1`, `0.2`.
   */
  const titleIndexes = new Set<number>();
  const h1Count = headings.filter(heading => heading.level === 1).length;
  if (headings[0]?.level === 1 && h1Count === 1) titleIndexes.add(0);

  // Chapters count from the shallowest NUMBERED level, so a document whose H1 is
  // its title still starts its chapters at `1`.
  const numberedLevels = headings
    .map((heading, index) => (titleIndexes.has(index) ? null : heading.level))
    .filter((level): level is number => level !== null);
  if (numberedLevels.length === 0) return headings.map(() => null);
  const base = Math.min(...numberedLevels);

  const counters: number[] = [];
  const out: Array<string | null> = [];

  headings.forEach((heading, index) => {
    if (titleIndexes.has(index)) {
      out.push(null);
      return;
    }

    const depth = heading.level - base;
    if (depth < 0) {
      out.push(null);
      return;
    }

    if (depth === 0) {
      // A new top-level chapter resets everything below it.
      counters.length = 1;
      counters[0] = (counters[0] ?? 0) + 1;
    } else {
      // Skipped levels stay 0, so `#` -> `###` reads `1` then `1.0.1`.
      while (counters.length <= depth) counters.push(0);
      counters.length = depth + 1;
      counters[depth] = (counters[depth] ?? 0) + 1;
    }

    out.push(counters.slice(0, depth + 1).map(value => value ?? 0).join('.'));
  });

  return out;
}

/**
 * Prefix heading lines with numbers, in place, without touching anything else.
 *
 * Only top-level heading LINES are considered: a `#` inside a fenced code block
 * must never become a chapter.
 */
export function applyNumbering(markdown: string, mode: NumberingMode): NumberingResult {
  const untouched: NumberingResult = {
    markdown,
    numbered: 0,
    alreadyNumbered: 0,
    titleSkipped: false,
    preview: [],
    changed: false,
  };
  if (mode !== 'auto') return untouched;

  const lines = markdown.split('\n');
  const headings: Heading[] = [];
  let fence: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) fence = marker;
      else if (line.trim().startsWith(fence) && line.trim().replace(/[`~]/g, '').length === 0) fence = null;
      continue;
    }
    if (fence !== null) continue;

    const atx = /^ {0,3}(#{1,6})\s+(\S.*?)\s*#*\s*$/.exec(line);
    if (atx) headings.push({ level: atx[1].length, text: atx[2].trim(), line: index });
  }

  if (headings.length === 0) return untouched;

  const numbers = computeNumbers(headings);
  let numbered = 0;
  let alreadyNumbered = 0;
  let titleSkipped = false;
  const preview: NumberingResult['preview'] = [];

  headings.forEach((heading, index) => {
    const number = numbers[index];
    const line = lines[heading.line] ?? '';
    const atx = /^( {0,3}#{1,6}\s+)(\S.*?)(\s*#*\s*)$/.exec(line);
    if (!atx) return;

    if (number === null) {
      if (!hasLeadingNumber(heading.text)) titleSkipped = true;
      return;
    }
    if (hasLeadingNumber(heading.text)) {
      alreadyNumbered += 1;
      return;
    }

    const next = `${atx[1]}${number} ${atx[2]}${atx[3]}`;
    if (next === line) return;
    lines[heading.line] = next;
    preview.push({ line: heading.line, before: line, after: next });
    numbered += 1;
  });

  return {
    markdown: lines.join('\n'),
    numbered,
    alreadyNumbered,
    titleSkipped,
    preview,
    changed: numbered > 0,
  };
}

/**
 * Where to put the numbered copy: the SAME directory as the source, because
 * md2docx resolves image paths relative to the markdown file. Moving it to a
 * temp dir would silently break every `![](assets/…)`.
 */
export function numberedScratchPath(markdownPath: string): string {
  const dir = markdownPath.slice(0, Math.max(markdownPath.lastIndexOf('/'), markdownPath.lastIndexOf('\\')) + 1);
  const stem = markdownPath
    .slice(dir.length)
    .replace(/\.(mdtxt|md)$/i, '');
  return `${dir}.${stem}.numbered.mdtxt`;
}
