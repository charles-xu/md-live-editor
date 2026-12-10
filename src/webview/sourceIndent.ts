/**
 * The keys the two source panels own between them: Tab / Shift+Tab (indent, and
 * the arithmetic behind it) and Enter (newline, carrying the line's own
 * indentation). The panels are the mermaid source area (a ProseMirror textblock)
 * and the block-formula panel (a `textarea`).
 *
 * ── Why this module exists ───────────────────────────────────────────────
 *
 * A contenteditable's own Tab behaviour is "move focus to the next focusable
 * element". Inside the mermaid panel that element is the 「完成」 button, so
 * pressing Tab while writing a diagram threw the caret out of the source and
 * onto the toolbar. Measured (`scripts/probe/search-panel.mjs`): after Tab,
 * `document.activeElement` was `mle-source-done` and the source text was
 * unchanged. The block-formula panel has the same problem one level down: Tab
 * in its `textarea` leaves the field, so a tab could not be typed at all.
 * The user's report is exactly that: 不能输入 tab。
 *
 * ── Spaces, not tabs ─────────────────────────────────────────────────────
 *
 * 「mermaid 编辑时，缩进其实不是 tab 是空格，把 tab 默认替换成缩进的空格数，这样
 * 编辑时比较方便对齐，免得打多个空格」。
 *
 * A tab jumps to the next tab stop whatever column it starts at, so lining a
 * label up under a node means counting columns by hand; whole numbers of spaces
 * put that arithmetic back within reach. mermaid accepts either (measured, same
 * probe), so this is purely about what the file should look like afterwards -
 * and spaces are what a diagram's own source is written with.
 *
 * The WIDTH is READ FROM THE BLOCK being edited (`indentWidthFor`): a diagram's
 * first line names its type and sits flush left, so the leading spaces of the
 * OTHER lines ARE its indent unit. The lines being re-indented are left out of
 * that reading, or the answer would be self-referential and creep upward - see
 * `indentWidthFor`. When nothing is left to measure - a brand-new diagram, a
 * one-line one, a line starting with a tab - `DEFAULT_INDENT_SIZE` (2) is used,
 * which is the user's own rule: 「不能识别的情况下，默认 2 个空格，这样少敲空格
 * 次数」. There is no setting for it: the file already answers the question, and a
 * number in a config that can disagree with the file buys nothing but the
 * "the value says one thing, the behaviour does another" trap. Tab and Shift+Tab
 * both go through `indentWidthFor`, so the two always agree and a
 * Tab-then-Shift+Tab round trip stays a no-op.
 *
 * ── Why the arithmetic lives here ────────────────────────────────────────
 *
 * Both panels must agree on what "indent this selection" means, and the edge
 * cases - a collapsed caret at the start of a line, a selection ending exactly
 * on a newline - are where two hand-written copies drift apart. Pure
 * functions over a STRING mean `node --test` can pin every one of them
 * without a DOM.
 */

/** Width to indent with when the source cannot say. The width mermaid's own examples use. */
export const DEFAULT_INDENT_SIZE = 2;

/** The widest indent we will believe the source is using. */
const MAX_INDENT_SIZE = 8;

/**
 * How many spaces one indent level is HERE: the width this source already uses,
 * else `DEFAULT_INDENT_SIZE`.
 *
 * The user's own observation is what this reads: a diagram's first line names
 * its type and sits flush left, so the leading spaces of the lines under it ARE
 * its indentation, and a width can simply be looked at:
 *
 *     flowchart LR          ← flush left, gives no evidence
 *       A --> B             ← 2 spaces
 *         B --> C           ← 4 (one more level)
 *
 * The SMALLEST run wins, because one level is the smallest unit present; the
 * deeper lines are the same unit repeated. Measured shapes
 * (`scripts/probe/search-panel.mjs`): `2 | 4` → 2, `4` → 4, none → default 2.
 *
 * Read per BLOCK, not per document, so a 4-space diagram inside a 2-space
 * document (or the other way round) still edits as itself. ONE function, called
 * by both panels and by both of Tab's directions: two answers to "how wide is a
 * level" is how a Tab-then-Shift+Tab round trip stops returning to where it
 * started.
 *
 * ── Why the range being edited is left out ───────────────────────────────
 *
 * The lines this key is ABOUT TO change cannot be evidence of the width, or the
 * answer becomes self-referential: on a diagram whose only indented line is the
 * caret's own, Tab reads its own last edit back and the line walks away -
 * `flowchart LR` / `  A --> B` goes 2 → 4 → 8 on repeated Tab, and a
 * Tab-then-Shift+Tab no longer returns to 2 but to 6 (measured). Excluding the
 * range makes the answer depend only on lines the key does not touch, so it is
 * the same before and after the edit and the round trip holds.
 *
 * What that costs, and why it is the right trade: a diagram whose ONLY indented
 * line is the one being edited (a fresh `flowchart LR` plus one line) reads no
 * width and falls back to `DEFAULT_INDENT_SIZE` - which is exactly the user's
 * 「不能识别的情况下，默认 2 个空格，这样少敲空格次数」. A diagram with several
 * lines keeps its own width, because the caret can only be on one of them.
 *
 * What makes a line unusable as evidence, and why each is refused:
 *  - **a tab** in its leading whitespace: a tab's width belongs to the editor,
 *    not to the file, so the answer would change with whichever editor opened
 *    it - the exact ambiguity the user asked to be rid of;
 *  - it holds only whitespace: nothing is aligned to it, and the spaces Tab has
 *    just put on an empty line would otherwise be read back as the unit, so
 *    indenting an empty line twice would go 2 then 4 (measured: the line walked
 *    2 → 4 → 6 → 8 before this rule);
 *  - a run over `MAX_INDENT_SIZE`, likelier to be a hand-aligned continuation
 *    line than an indent unit.
 *
 * `from`/`to` are the selection, in offsets into `text`; their whole LINES are
 * excluded (the same span `indentLines`/`outdentLines` patch).
 */
export function indentWidthFor(text: string, from: number, to: number): number {
  return detectIndentWidth(text, lineStartAt(text, from), lineEndAt(text, to, from)) ?? DEFAULT_INDENT_SIZE;
}

/** The smallest indent the other lines show, or null when they do not show one. */
function detectIndentWidth(text: string, skipStart: number, skipEnd: number): number | null {
  let smallest = Number.POSITIVE_INFINITY;
  let cursor = 0;
  for (const line of text.split('\n')) {
    const start = cursor;
    cursor += line.length + 1;
    if (start >= skipStart && start <= skipEnd) continue;
    const leading = /^[ \t]+/.exec(line);
    if (!leading) continue;
    if (leading[0].includes('\t')) return null;
    if (leading[0].length === line.length) continue;
    if (leading[0].length < smallest) smallest = leading[0].length;
  }
  // Every run counted has at least one space, so a finite `smallest` is >= 1.
  if (!Number.isFinite(smallest) || smallest > MAX_INDENT_SIZE) return null;
  return smallest;
}

/**
 * What one Enter at `offset` should insert: a newline, then the indentation of
 * the line the caret is on. 「回车换行时，继承上一行的缩进」.
 *
 * Verbatim, not "one level": the line above may sit two levels deep (a node
 * inside a subgraph, a line inside a `loop`), and what the user wants is the
 * new line to start where the old one started. Re-deriving a level here would
 * need `indentWidthFor` and would quietly disagree with the line above whenever
 * the file is not written in whole levels (a hand-aligned continuation line).
 * Copying the whitespace is the same rule as everywhere else in this module:
 * the file already says what it wants.
 *
 * A TAB is copied as a tab for the same reason - an old file indented with tabs
 * keeps its style - even though new indentation inserted by Tab is spaces.
 *
 * The indentation is the line's own leading whitespace, whatever column the
 * caret is at: VSCode's `full` autoIndent does the same, and the alternative
 * ("only the part left of the caret") makes Enter behave differently depending
 * on where in the line you pressed it, which is worse than predictable.
 */
export function newlineIndentAt(text: string, offset: number): string {
  const clamped = Math.max(0, Math.min(text.length, offset));
  const lineStart = lineStartAt(text, clamped);
  const indent = /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
  return `\n${indent}`;
}

/**
 * A patch that replaces `[from, to)` with `insert` and puts the caret after it.
 *
 * The same shape `applyPatchToField` takes, so a `textarea` gets an insert
 * through the field's own editing pipeline (undo included) rather than by
 * assigning `value`. The mermaid panel does its own ProseMirror transaction,
 * because there the text IS the document.
 */
export function insertTextAt(text: string, from: number, to: number, insert: string): LinePatch {
  return {
    text: text.slice(0, from) + insert + text.slice(to),
    replacement: insert,
    sliceFrom: from,
    sliceTo: to,
    from: from + insert.length,
    to: from + insert.length,
  };
}

/**
 * The indent string for one level, from the width `indentWidthFor` returned.
 *
 * Guarded rather than trusted: the module is reached from a file's own bytes,
 * and a NaN or a 0 would make Tab insert nothing at all - a "the key stopped
 * working" report for what is really arithmetic on a strange line.
 */
function indentUnit(size: number): string {
  if (!Number.isFinite(size) || size < 1) return ' '.repeat(DEFAULT_INDENT_SIZE);
  return ' '.repeat(Math.min(MAX_INDENT_SIZE, Math.floor(size)));
}

export interface LinePatch {
  /** The whole text after patching. */
  text: string;
  /**
   * The text that REPLACES `sliceFrom…sliceTo`.
   *
   * Deliberately not derivable at the call site: `sliceFrom`/`sliceTo` are
   * offsets into the ORIGINAL text, so slicing `text` with them returns the
   * wrong characters (and silently drops one per line when a space was added).
   * The first version of this module did exactly that, and the symptom was an
   * indented line missing its last character.
   */
  replacement: string;
  /** Start of the patched span, as an offset into the ORIGINAL text. */
  sliceFrom: number;
  /** End of the patched span, as an offset into the ORIGINAL text. */
  sliceTo: number;
  /** Where the selection start moves to (offset into `text`). */
  from: number;
  /** Where the selection end moves to (offset into `text`). */
  to: number;
}

/** Offset of the first character of the line containing `offset`. */
function lineStartAt(text: string, offset: number): number {
  return text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
}

/**
 * Offset just past the last character of the line containing `offset`.
 *
 * `to` sits at a line START when a selection ends exactly on a newline, and
 * that next line is not part of the selection - counting it would indent one
 * line too many, which is what "select two lines, get three indented" looks
 * like.
 */
function lineEndAt(text: string, offset: number, from: number): number {
  if (offset > from && text[offset - 1] === '\n') return offset - 1;
  const index = text.indexOf('\n', offset);
  return index === -1 ? text.length : index;
}

/**
 * Indent every line the range touches by ONE level, `width` spaces.
 *
 * Blank lines are left alone in a MULTI-LINE selection deliberately: they carry
 * no text, and giving them indentation would write trailing whitespace into the
 * file for no visual gain.
 *
 * An EMPTY LINE WITH THE CARET ON IT is the exception, and it is the case the
 * user reported: 新起一行，按 Tab 没反应。 Pressing Enter in a diagram creates an
 * empty line, and that is precisely the line you want to indent before typing
 * on it - skipping it made Tab look broken exactly where it is most used
 * (measured on a real editor: the source came back byte-identical and the event
 * was still consumed, so nothing at all happened). A collapsed caret touches one
 * line, so `from === to` is the whole distinction: with a real selection the old
 * rule holds, with a caret there is no "trailing" whitespace to worry about -
 * the user is about to type on that line.
 *
 * `width` is a parameter rather than read here so the two panels and both of
 * Tab's directions share ONE answer, computed once by `indentWidthFor` at the
 * call site.
 */
export function indentLines(
  text: string,
  from: number,
  to: number,
  width: number
): LinePatch {
  const unit = indentUnit(width);
  const start = lineStartAt(text, from);
  const end = lineEndAt(text, to, from);
  const slice = text.slice(start, end);
  const caretOnly = from === to;
  const patched = slice
    .split('\n')
    .map(line => (line.length === 0 && !caretOnly ? line : unit + line))
    .join('\n');
  return {
    text: text.slice(0, start) + patched + text.slice(end),
    replacement: patched,
    sliceFrom: start,
    sliceTo: end,
    // The line holding the selection start always gained exactly one unit, so
    // the start shifts by that much; the end shifts by however many lines
    // gained one - which is `patched.length - slice.length`.
    from: from + unit.length,
    to: to + (patched.length - slice.length),
  };
}

/**
 * Remove one level of indentation from every non-empty line the range touches.
 *
 * One tab, or up to `width` leading spaces - the two shapes `indentLines` and a
 * hand-typed source can produce. A tab is removed whole whenever it is there:
 * a tab is one indent level no matter how wide that block's spaces are, and
 * cutting spaces out of the middle of a tab would leave a ragged half-level
 * behind.
 *
 * A line that cannot lose anything is left as it is, so the patch can be
 * identical to the input; the caller must treat that as "handled, nothing
 * changed" rather than "not handled", because falling through would move the
 * focus - the very thing this module exists to prevent.
 */
export function outdentLines(
  text: string,
  from: number,
  to: number,
  width: number
): LinePatch {
  // Through `indentUnit` so the width is clamped exactly the way `indentLines`
  // clamps it: a NaN or a 0 must not reach the regex below, where it would eat
  // the whole line (or nothing) instead of one level.
  const unit = indentUnit(width);
  const start = lineStartAt(text, from);
  const end = lineEndAt(text, to, from);
  const slice = text.slice(start, end);

  let removedInFirstLine = 0;
  let removedTotal = 0;
  const patched = slice
    .split('\n')
    .map((line, index) => {
      const stripped = stripOneLevel(line, unit.length);
      if (index === 0) removedInFirstLine = stripped.removed;
      removedTotal += stripped.removed;
      return stripped.line;
    })
    .join('\n');

  return {
    text: text.slice(0, start) + patched + text.slice(end),
    replacement: patched,
    sliceFrom: start,
    sliceTo: end,
    from: Math.max(start, from - removedInFirstLine),
    // The end can only move back as far as the slice's own start; a selection
    // that sat entirely inside the removed indentation collapses there rather
    // than going negative.
    to: Math.max(start, to - removedTotal),
  };
}

/**
 * Drop one indent level from a line.
 *
 * A tab first (whole), then up to `width` spaces. A tab counts as ONE level
 * even when that block's spaces are 2: the two shapes exist because a file may
 * have been written either way, and "one tab" is unambiguously one level.
 */
function stripOneLevel(line: string, width: number): { line: string; removed: number } {
  if (line.length === 0) return { line, removed: 0 };
  if (line.startsWith('\t')) return { line: line.slice(1), removed: 1 };
  const spaces = new RegExp(`^ {1,${width}}`).exec(line);
  if (spaces) return { line: line.slice(spaces[0].length), removed: spaces[0].length };
  return { line, removed: 0 };
}

/**
 * Apply a patch to a `textarea`/`input`, keeping the browser's own undo stack.
 *
 * `document.execCommand('insertText')` goes through the field's real editing
 * pipeline, so Ctrl+Z still undoes a Tab; assigning `value` directly wipes
 * that stack. execCommand replaces the current SELECTION, so the patched span
 * is selected first and the new text is inserted over it.
 *
 * Returns whether execCommand did it. Assigning `value` is the fallback for
 * when it did not (unsupported, or the field is read-only); a fallback that
 * silently did nothing would look like "Tab is broken again", which is the
 * failure this whole path exists to fix.
 *
 * The `field.value === patch.text` check is not decoration: a field with a
 * `maxlength` (or an input type that rejects the character) takes the
 * execCommand but not the text, and reporting success then would leave the
 * caret on text that is not there.
 */
export function applyPatchToField(
  field: HTMLTextAreaElement | HTMLInputElement,
  patch: LinePatch
): boolean {
  field.setSelectionRange(patch.sliceFrom, patch.sliceTo);
  let inserted = false;
  try {
    inserted = document.execCommand('insertText', false, patch.replacement);
  } catch {
    inserted = false;
  }
  if (inserted && field.value === patch.text) {
    field.setSelectionRange(patch.from, patch.to);
    return true;
  }
  field.value = patch.text;
  field.setSelectionRange(patch.from, patch.to);
  return false;
}
