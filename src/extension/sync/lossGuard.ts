/**
 * What the rich view cannot represent INLINE.
 *
 * Block-level raw HTML is safe here: `extensions/preservedHtml.ts` keeps every
 * `html_block` verbatim, comments included. Inline HTML is different - a
 * ProseMirror schema has no place for `<mark>` or `<span style=…>` unless a
 * mark exists for it, so the serializer drops it when that block is edited.
 *
 * This module only REPORTS. The webview turns the report into a warning the
 * user can act on; nothing here changes the document.
 */
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: true, linkify: false });

/**
 * Inline tags the schema can round-trip through MARKDOWN syntax.
 * `<u>` and `<span>` are deliberately absent: TipTap has an underline mark, but
 * Markdown has no underline syntax, so the serializer drops it. `<a>` counts
 * only with an href, and closing tags are never classified at all.
 */
const REPRESENTABLE = new Set([
  'a',
  'strong',
  'b',
  'em',
  'i',
  'code',
  's',
  'del',
  'strike',
  'img',
  'br',
]);

/** Tags whose loss changes meaning, not just appearance. */
const SEMANTIC = new Set([
  'a',
  'img',
  'br',
  'code',
  'del',
  'ins',
  'iframe',
  'script',
  'style',
  'svg',
  'video',
  'audio',
  'sup',
  'sub',
]);

const TAG_NAME = /^<\s*\/?\s*([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/;

export interface InlineHtmlFinding {
  tag: string;
  count: number;
  /** 1-based line where the block containing it starts. */
  line: number;
  /** True when only formatting is lost; false when content or meaning changes. */
  formattingOnly: boolean;
}

export interface LossReport {
  findings: InlineHtmlFinding[];
  /** Occurrences that will not survive an edit of their own block. */
  total: number;
  /** True when at least one loss changes meaning rather than appearance. */
  semantic: boolean;
}

function classify(tag: string, attributes: string): 'ok' | 'formatting' | 'semantic' {
  const name = tag.toLowerCase();
  if (name === 'a') return /\bhref\s*=/i.test(attributes) ? 'ok' : 'semantic';
  if (REPRESENTABLE.has(name)) return 'ok';
  return SEMANTIC.has(name) ? 'semantic' : 'formatting';
}

export function detectInlineHtmlLoss(markdown: string): LossReport {
  if (!markdown.includes('<')) return { findings: [], total: 0, semantic: false };

  const byTag = new Map<string, InlineHtmlFinding>();

  for (const token of md.parse(markdown, {})) {
    // html_block is preserved verbatim, so it is never a loss.
    if (token.type !== 'inline' || !token.children) continue;
    const line = (token.map?.[0] ?? 0) + 1;

    for (const child of token.children) {
      if (child.type !== 'html_inline') continue;
      const trimmed = child.content.trim();
      // A closing tag carries no information of its own; the opening tag was
      // already counted.
      if (/^<\s*\//.test(trimmed)) continue;
      const match = TAG_NAME.exec(trimmed);
      if (!match) continue;
      const verdict = classify(match[1], match[2] ?? '');
      if (verdict === 'ok') continue;

      const tag = match[1].toLowerCase();
      const existing = byTag.get(tag);
      if (existing) {
        existing.count += 1;
        existing.formattingOnly &&= verdict === 'formatting';
      } else {
        byTag.set(tag, { tag, count: 1, line, formattingOnly: verdict === 'formatting' });
      }
    }
  }

  const findings = [...byTag.values()].sort(
    (a, b) => Number(a.formattingOnly) - Number(b.formattingOnly) || b.count - a.count || a.line - b.line
  );
  return {
    findings,
    total: findings.reduce((sum, item) => sum + item.count, 0),
    semantic: findings.some(item => !item.formattingOnly),
  };
}

/** Banner text, e.g. `<mark> ×3、<span> ×1`. */
export function summarizeLoss(report: LossReport): string {
  if (report.total === 0) return '';
  return report.findings
    .slice(0, 4)
    .map(finding => `<${finding.tag}> ×${finding.count}`)
    .join('、');
}
