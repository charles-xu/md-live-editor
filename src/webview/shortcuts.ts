/**
 * Typora-compatible keyboard shortcuts.
 *
 * Why this lives in `editorProps.handleKeyDown` instead of `addKeyboardShortcuts`:
 * ProseMirror's `someProp` checks `view._props[prop]` BEFORE any plugin, so this
 * handler gets first refusal on every key. That is what lets `Mod+Shift+Q` win
 * over TipTap's own `Mod-Shift-b` for blockquote instead of both firing.
 *
 * Platform note: Typora's macOS column shows ⌘ where its Windows column shows
 * Ctrl for the same command, so `Mod` is normalized to "ctrl OR meta" here and
 * one table serves both platforms.
 *
 * The webview is a keybinding island: VS Code's keybinding service does not see
 * keys typed inside the iframe, so nothing here is inherited and everything we
 * want must be implemented. A key that is NOT in the table below is simply not
 * consumed, which is what lets Ctrl+P / Ctrl+W / F1 reach the workbench - no
 * allow-list is needed for that, and the one that used to live here
 * (`NEVER_HANDLED`) had no key in common with the table, so it could never fire.
 */
import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { blockRange, sentenceRange, wordRange, covers, type Range } from './selection';
import { CellSelection, moveTableColumn, selectedRect } from '@tiptap/pm/tables';
import { toggleCodeBlockSelection } from './codeBlockToggle';

export interface HostBridge {
  /** Open the anchored link-address prompt at the caret (drawn by the webview). */
  editLink(): void;
  insertImage(): void;
  focusOutline(): void;
  toggleSidebar(): void;
  /**
   * Open the raw source beside the rich view, scrolled to `line` (1-based).
   * The line comes from the renderer's own viewport->source mapping, because
   * the host has no way to know which block the user is looking at.
   */
  toggleSourceMode(line?: number): void;
}

export interface ShortcutContext {
  editor: Editor;
  host: HostBridge;
  toggleFocusMode(): void;
  toggleTypewriterMode(): void;
}

/** Canonical key name, e.g. `Mod+Shift+Q`, `Alt+Shift+5`, `Mod+\\`, `F8`. */
/**
 * Shifted punctuation reports the shifted character, not the key. Typora binds
 * `Ctrl+Shift+[` for ordered lists, but the browser delivers key '{'. Without
 * folding back to the physical key, the binding can never match - and on a
 * different keyboard layout the shifted character differs again, so matching on
 * the physical key is also the layout-tolerant choice.
 */
const SHIFTED_BASE: Record<string, string> = {
  '~': '`',
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  _: '-',
  '+': '=',
  '{': '[',
  '}': ']',
  '|': '\\',
  ':': ';',
  '"': "'",
  '<': ',',
  '>': '.',
  '?': '/',
};

export function keyName(event: KeyboardEvent): string {
  const parts: string[] = [];
  const mod = event.ctrlKey || event.metaKey;
  if (mod) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  // Always record Shift. Letters already carry it in their case, but the
  // bindings are written as `Mod+Shift+I` so that is consistent; punctuation is
  // folded back to the physical key above, so Shift must be stated explicitly.
  if (event.shiftKey) parts.push('Shift');

  const base = SHIFTED_BASE[event.key] ?? event.key;
  parts.push(base.length === 1 ? base.toUpperCase() : base);
  return parts.join('+');
}

export interface Binding {
  keys: string;
  label: string;
  /** Typora's own Windows/Linux binding, for the comparison table. */
  typora: string;
  run: (ctx: ShortcutContext) => boolean;
}

/**
 * The heading level at the caret, 1-6, or null when the caret is not in one.
 *
 * TWO-argument `isActive`, not the single-object form. In TipTap 3 the object
 * form is silently dead: `isActive({ heading: { level } })` passes `name =
 * null` into the helper, which then looks for an attribute literally called
 * `heading` on whichever node matched - no node has one, so it is always
 * false. Measured on this build: every level reported `false` for the
 * single-object form and `true` for the two-argument one.
 *
 * That made Ctrl+= / Ctrl+- do nothing at all (they both start by asking this
 * question), and it would have made the toolbar's H1/H2/H3 buttons look
 * permanently un-pressed. A false negative here has no error attached to it,
 * which is why it survived: the command "succeeded" and simply changed nothing.
 *
 * Pinned by `test/shortcuts.typora.test.mjs` → 「Ctrl+= / Ctrl+- 真的升降标题级别」,
 * which puts the caret INSIDE a heading: a select-all fixture cannot see this,
 * because the guard is false either way there and the command takes the
 * "not a heading → make it H1" branch.
 */
function headingLevel(editor: Editor): number | null {
  for (let level = 1; level <= 6; level += 1) {
    if (editor.isActive('heading', { level })) return level;
  }
  return null;
}

/** The table cell under the caret, as a single-cell CellSelection. */
function selectCell(editor: Editor): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  let cellDepth = -1;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'tableCell' || $from.node(depth).type.name === 'tableHeader') {
      cellDepth = depth;
      break;
    }
  }
  if (cellDepth < 0) return false;
  const cellPos = $from.before(cellDepth);
  // The position is ROW-LEVEL: `cellPos` is the gap just before the cell, so
  // `doc.resolve(cellPos).parent` is the tableRow and `nodeAfter` is the cell -
  // exactly what `CellSelection` expects (it calls `node(-1)` to find the
  // table). Passing `cellPos + 1` resolves INSIDE the cell, so `node(-1)` is
  // the tableRow and `TableMap.get` throws "Not a table node: tableRow".
  // `dispatchShortcut` catches that and reports the key as consumed, which made
  // Alt+←/→ a silent no-op. Measured: row-level → columns actually swap.
  const selection = CellSelection.create(state.doc, cellPos);
  if (!selection) return false;
  editor.view.dispatch(state.tr.setSelection(selection));
  return true;
}

function moveColumnUnderCaret(editor: Editor, direction: -1 | 1): boolean {
  if (!editor.isActive('table')) return false;
  // moveTableColumn works on a CellSelection; a plain caret needs promoting first.
  if (!(editor.state.selection instanceof CellSelection) && !selectCell(editor)) return false;

  const state = editor.state;
  // `selectedRect` already knows which column the selection starts in. Deriving
  // the index by walking nodes instead (the old code did) walked the WRONG
  // parent: `selectionCell` returns the resolved position AT THE ROW depth, so
  // `node(depth)` is the tableRow and `node(depth - 1)` the table - the scan
  // then matched the row among the table's children and always produced 0.
  // Right-move looked fine (it moved column 0) while left-move from column B
  // computed to = -1 and quietly declined: "Alt+← does nothing".
  const rect = selectedRect(state);
  const from = rect.left;
  const to = from + direction;
  if (to < 0 || to >= rect.map.width) return false;
  return moveTableColumn({ from, to })(state, editor.view.dispatch, editor.view);
}

/** Swap the top-level block under the caret with its neighbour. */
export function moveBlock(editor: Editor, direction: -1 | 1): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  if ($from.depth !== 1) return false;
  const index = $from.index(0);
  const target = direction < 0 ? index - 1 : index + 1;
  if (target < 0 || target >= state.doc.childCount) return false;

  const moved = state.doc.child(index);
  const anchor = state.doc.child(target);
  const first = Math.min(index, target);

  let offset = 1; // doc content starts at position 1
  for (let i = 0; i < first; i += 1) offset += state.doc.child(i).nodeSize;
  const spanEnd = offset + anchor.nodeSize + moved.nodeSize;

  const tr = state.tr.replaceWith(offset, spanEnd, direction < 0 ? [moved, anchor] : [anchor, moved]);
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Map an offset within a textblock's TEXT to an absolute document position.
 *
 * `blockStart + offset` is only correct when the block is pure text. Images,
 * math and other inline atoms occupy one document position but zero characters,
 * so a naive addition drifts left every time one is skipped - which shows up as
 * "Ctrl+D selects the wrong thing" on any document containing an inline image.
 */
export function offsetToPosition(block: PMNode, blockStart: number, offset: number): number {
  let remaining = Math.max(0, offset);
  let result = blockStart;
  let done = false;

  block.forEach((child, childOffset) => {
    if (done) return false;
    const length = child.isText ? (child.text?.length ?? 0) : 0;
    if (length === 0) {
      // A leaf node (image, hard break, math) sits at one position.
      if (remaining === 0) {
        result = blockStart + childOffset;
        done = true;
        return false;
      }
      return true;
    }
    if (remaining <= length) {
      result = blockStart + childOffset + remaining;
      done = true;
      return false;
    }
    remaining -= length;
    return true;
  });

  if (!done) result = blockStart + block.textContent.length;
  return result;
}

/**
 * The inverse of `offsetToPosition`: an absolute document position to an offset
 * in the block's TEXT.
 *
 * `$from.parentOffset` counts DOCUMENT POSITIONS, not characters. With an
 * inline atom (image, math, hard break) in the block, the two diverge by one
 * per atom - so passing parentOffset straight into wordRange drifts the caret
 * rightward and selects the wrong word. Measured: 「文字 ![图](a.png) 后续文字」
 * selected 「文字」 instead of 「后续文字」.
 */
export function positionToOffset(block: PMNode, blockStart: number, position: number): number {
  const target = Math.max(0, position - blockStart);
  let textOffset = 0;
  let found: number | null = null;

  block.forEach((child, childOffset) => {
    if (found !== null) return false;
    const length = child.isText ? (child.text?.length ?? 0) : 0;
    if (length === 0) {
      // A leaf occupies one position and zero characters.
      if (target <= childOffset + 1) {
        found = textOffset;
        return false;
      }
      return true;
    }
    if (target <= childOffset + length) {
      found = textOffset + (target - childOffset);
      return false;
    }
    textOffset += length;
    return true;
  });

  return found ?? textOffset;
}

interface BlockContext {
  block: PMNode;
  blockStart: number;
  blockEnd: number;
  caretOffset: number;
}

function blockContext(editor: Editor): BlockContext | null {
  const { $from } = editor.state.selection;
  if ($from.depth === 0) return null;
  const block = $from.node($from.depth);
  if (!block.isTextblock) return null;
  const blockStart = $from.start($from.depth);
  return {
    block,
    blockStart,
    blockEnd: $from.end($from.depth),
    // NOT $from.parentOffset: that is a position count, not a character count.
    caretOffset: positionToOffset(block, blockStart, $from.pos),
  };
}

function selectRange(editor: Editor, range: Range): boolean {
  const context = blockContext(editor);
  if (!context) return false;
  const from = offsetToPosition(context.block, context.blockStart, range.from);
  const to = offsetToPosition(context.block, context.blockStart, range.to);
  if (to <= from) return false;
  const tr = editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Structured selection, escalating on repeat presses: word -> sentence -> block.
 * Typora has these as separate commands, but a second press that collapses back
 * to one character feels broken, so an already-covered range grows instead.
 */
export function selectUnit(editor: Editor, unit: 'word' | 'sentence' | 'block'): boolean {
  const context = blockContext(editor);
  if (!context) return false;
  // `Node.text` only exists on Text nodes; on a textblock it is undefined at
  // runtime even though the typings let it through. textContent is the generic one.
  const text = context.block.textContent;
  const { selection } = editor.state;

  if (unit === 'block') return selectRange(editor, blockRange(text));
  const base = unit === 'word'
    ? wordRange(text, context.caretOffset)
    : sentenceRange(text, context.caretOffset);

  // Already selected: escalate rather than collapse back to one word.
  if (covers({ from: selection.from, to: selection.to }, {
    from: base.from + context.blockStart,
    to: base.to + context.blockStart,
  }) && selection.from !== selection.to) {
    return selectUnit(editor, unit === 'word' ? 'sentence' : 'block');
  }
  return selectRange(editor, base);
}

/**
 * Select Styled Scope: the full run of every mark touching the caret, so
 * `Ctrl+E` on text inside `**bold [link](…)**` selects the whole styled span.
 */
export function selectScope(editor: Editor): boolean {
  const context = blockContext(editor);
  if (!context) return false;
  const { state } = editor;
  const { $from, empty } = state.selection;
  const marks = empty
    ? ($from.nodeBefore?.marks ?? []).concat($from.nodeAfter?.marks ?? [])
    : state.storedMarks ?? $from.marks();
  if (!marks || marks.length === 0) return selectUnit(editor, 'word');

  let best: Range = { from: context.caretOffset, to: context.caretOffset };
  let offset = 0;
  context.block.forEach(child => {
    const length = child.isText ? (child.text?.length ?? 0) : 0;
    if (length === 0) return true;
    for (const mark of marks) {
      if (child.marks.some(existing => existing.type === mark.type)) {
        if (offset < best.from) best = { from: offset, to: best.to };
        if (offset + length > best.to) best = { from: best.from, to: offset + length };
      }
    }
    offset += length;
    return true;
  });

  if (best.to <= best.from) return selectUnit(editor, 'word');
  return selectRange(editor, best);
}

export const TYPORA_BINDINGS: Binding[] = [
  // ---- Format ----------------------------------------------------------
  { keys: 'Mod+B', label: '加粗', typora: 'Ctrl+B', run: ({ editor }) => editor.chain().focus().toggleBold().run() },
  { keys: 'Mod+I', label: '斜体', typora: 'Ctrl+I', run: ({ editor }) => editor.chain().focus().toggleItalic().run() },
  { keys: 'Mod+U', label: '下划线', typora: 'Ctrl+U', run: ({ editor }) => editor.chain().focus().toggleUnderline().run() },
  {
    keys: 'Mod+Shift+`',
    label: '行内代码',
    typora: 'Ctrl+Shift+`',
    run: ({ editor }) => editor.chain().focus().toggleCode().run(),
  },
  {
    keys: 'Alt+Shift+5',
    label: '删除线',
    typora: 'Alt+Shift+5',
    run: ({ editor }) => editor.chain().focus().toggleStrike().run(),
  },
  { keys: 'Mod+K', label: '超链接', typora: 'Ctrl+K', run: ({ host }) => (host.editLink(), true) },
  { keys: 'Mod+Shift+I', label: '插入图片', typora: 'Ctrl+Shift+I', run: ({ host }) => (host.insertImage(), true) },
  {
    keys: 'Mod+\\',
    label: '清除格式',
    typora: 'Ctrl+\\',
    run: ({ editor }) =>
      editor.chain().focus().clearNodes().unsetAllMarks().run(),
  },

  // ---- Paragraph -------------------------------------------------------
  ...([1, 2, 3, 4, 5, 6] as const).map<Binding>(level => ({
    keys: `Mod+${level}`,
    label: `标题 ${level}`,
    typora: `Ctrl+${level}`,
    run: ({ editor }) => editor.chain().focus().toggleHeading({ level }).run(),
  })),
  { keys: 'Mod+0', label: '段落', typora: 'Ctrl+0', run: ({ editor }) => editor.chain().focus().setParagraph().run() },
  {
    keys: 'Mod+=',
    label: '提升标题级别',
    typora: 'Ctrl+=',
    run: ({ editor }) => {
      const level = headingLevel(editor);
      if (level === null) return editor.chain().focus().toggleHeading({ level: 1 }).run();
      if (level === 1) return false;
      return editor.chain().focus().toggleHeading({ level: (level - 1) as 1 }).run();
    },
  },
  {
    keys: 'Mod+-',
    label: '降低标题级别',
    typora: 'Ctrl+-',
    run: ({ editor }) => {
      const level = headingLevel(editor);
      if (level === null) return false;
      if (level === 6) return editor.chain().focus().setParagraph().run();
      return editor.chain().focus().toggleHeading({ level: (level + 1) as 2 }).run();
    },
  },
  {
    keys: 'Mod+T',
    label: '插入表格',
    typora: 'Ctrl+T',
    run: ({ editor }) => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    keys: 'Mod+Enter',
    label: '表格下方加行',
    typora: 'Ctrl+Enter',
    // Outside a table this must stay ProseMirror's hard break.
    run: ({ editor }) => (editor.isActive('table') ? editor.chain().focus().addRowAfter().run() : false),
  },
  {
    keys: 'Mod+Shift+Backspace',
    label: '删除表格行',
    typora: 'Ctrl+Shift+Backspace',
    run: ({ editor }) => (editor.isActive('table') ? editor.chain().focus().deleteRow().run() : false),
  },
  {
    keys: 'Alt+ArrowLeft',
    label: '列左移',
    typora: 'Alt+Left',
    run: ({ editor }) => moveColumnUnderCaret(editor, -1),
  },
  {
    keys: 'Alt+ArrowRight',
    label: '列右移',
    typora: 'Alt+Right',
    run: ({ editor }) => moveColumnUnderCaret(editor, 1),
  },
  {
    keys: 'Mod+Shift+M',
    label: '公式块',
    typora: 'Ctrl+Shift+M',
    run: ({ editor }) =>
      editor.chain().focus().insertContent({ type: 'blockMath', attrs: { latex: '' } }).run(),
  },
  {
    keys: 'Mod+Shift+K',
    label: '代码块',
    typora: 'Ctrl+Shift+K',
    // 走 codeBlockToggle：TipTap 自己的 toggleCodeBlock 用 isNodeActive 判活跃，
    // 而那个判定在「Ctrl+A 选中文档」时恒为 false（文档末尾的必需空段落把长度比较
    // 拉低了），于是代码块永远关不掉。详见 codeBlockToggle.ts。
    run: ({ editor }) => toggleCodeBlockSelection(editor),
  },
  {
    keys: 'Mod+Shift+Q',
    label: '引用',
    typora: 'Ctrl+Shift+Q',
    run: ({ editor }) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    keys: 'Mod+Shift+[',
    label: '有序列表',
    typora: 'Ctrl+Shift+[',
    run: ({ editor }) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    keys: 'Mod+Shift+]',
    label: '无序列表',
    typora: 'Ctrl+Shift+]',
    run: ({ editor }) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    keys: 'Mod+Shift+X',
    label: '任务列表',
    typora: 'Ctrl+Shift+X',
    run: ({ editor }) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    keys: 'Mod+]',
    label: '增加缩进',
    typora: 'Ctrl+]',
    // `listItem`, not `list`: there is no node called `list` in the schema
    // (only `bulletList` / `orderedList` / `taskList` and their `listItem`), and
    // `isActive` with an unknown name returns false WITHOUT raising - so this
    // guard silently turned both indentation keys into no-ops. Measured:
    // `isActive('list')` false, `isActive('listItem')` true, in a bullet list.
    // `sinkListItem`/`liftListItem` were already asking for `listItem`, so the
    // guard was the only place using the name that does not exist.
    run: ({ editor }) => (editor.isActive('listItem') ? editor.chain().focus().sinkListItem('listItem').run() : false),
  },
  {
    keys: 'Mod+[',
    label: '减少缩进',
    typora: 'Ctrl+[',
    run: ({ editor }) => (editor.isActive('listItem') ? editor.chain().focus().liftListItem('listItem').run() : false),
  },
  {
    keys: 'Alt+ArrowUp',
    label: '上移块',
    typora: 'Alt+Up',
    run: ({ editor }) => moveBlock(editor, -1),
  },
  {
    keys: 'Alt+ArrowDown',
    label: '下移块',
    typora: 'Alt+Down',
    run: ({ editor }) => moveBlock(editor, 1),
  },

  // ---- 结构化选择（Typora Edit ▸ Selection） ----------------------
  {
    keys: 'Mod+D',
    label: '选中单词',
    typora: 'Ctrl+D',
    run: ({ editor }) => selectUnit(editor, 'word'),
  },
  {
    keys: 'Mod+L',
    label: '选中句子',
    typora: 'Ctrl+L',
    run: ({ editor }) => selectUnit(editor, 'sentence'),
  },
  {
    keys: 'Mod+E',
    label: '选中样式域',
    typora: 'Ctrl+E',
    run: ({ editor }) => selectScope(editor),
  },
  {
    keys: 'Mod+Alt+P',
    label: '选中段落/块',
    typora: 'Ctrl+Alt+P',
    run: ({ editor }) => selectUnit(editor, 'block'),
  },

  // ---- View ------------------------------------------------------------
  {
    keys: 'Mod+/',
    label: '源码模式',
    typora: 'Ctrl+/',
    // No explicit line: the webview's host bridge knows the current viewport and
    // supplies it, so the source pane opens aligned instead of at line 1.
    run: ({ host }) => (host.toggleSourceMode(), true),
  },
  { keys: 'F8', label: '专注模式', typora: 'F8', run: ({ toggleFocusMode }) => (toggleFocusMode(), true) },
  {
    keys: 'F9',
    label: '打字机模式',
    typora: 'F9',
    run: ({ toggleTypewriterMode }) => (toggleTypewriterMode(), true),
  },
  { keys: 'Mod+Shift+1', label: '大纲', typora: 'Ctrl+Shift+1', run: ({ host }) => (host.focusOutline(), true) },
  { keys: 'Mod+Shift+L', label: '侧栏', typora: 'Ctrl+Shift+L', run: ({ host }) => (host.toggleSidebar(), true) },
];

const BY_KEY = new Map<string, Binding>(TYPORA_BINDINGS.map(binding => [binding.keys, binding]));

export function lookupBinding(name: string): Binding | undefined {
  return BY_KEY.get(name);
}

/**
 * Returns true when the key was consumed. Unmatched keys fall through to
 * ProseMirror's own plugins - notably Ctrl+Z / Ctrl+Y, which must stay with
 * ProseMirror's history keymap.
 *
 * Consume ONLY when the binding says it acted. The old order was
 * `preventDefault()` first, run second: a binding that declines (Ctrl+Enter
 * outside a table, Ctrl+- outside a heading, Ctrl+] outside a list - all of
 * which are real keys elsewhere) still had its key swallowed, and
 * `dispatchShortcut` returned false so nothing downstream knew. Running first
 * and preventing only on success keeps "declined" and "handled" distinct.
 */
export function dispatchShortcut(event: KeyboardEvent, ctx: ShortcutContext): boolean {
  const name = keyName(event);
  const binding = lookupBinding(name);
  if (!binding) return false;
  let handled = false;
  try {
    handled = binding.run(ctx) !== false;
  } catch {
    // A throwing binding has not done the command; leave the key alone rather
    // than reporting success for something that never ran.
    return false;
  }
  if (!handled) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}
