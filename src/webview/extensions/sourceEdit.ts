/**
 * In-place source editing, shared by the two nodes that have it: mermaid
 * diagrams and math formulas.
 *
 * Both show the rendered thing by default and expand a source panel on
 * double-click, both close on Esc / 「完成」, and both can be deleted from that
 * panel. Keeping the registry and the bar in ONE place is what stops the two
 * from drifting: written separately, the math one had ended up as a floating
 * box anchored at the caret - a different interaction for the same gesture,
 * which is exactly what the user reported.
 *
 * Why a registry instead of a keydown listener on the NodeView's own DOM: the
 * event never reaches it. In a real browser the target of a keydown is the
 * element holding focus, and entering edit mode calls `editor.commands.focus()`,
 * so focus is on the contenteditable ROOT (`view.dom`). The NodeView's `dom` is
 * a DESCENDANT of that root and events bubble upward, so a listener there fires
 * zero times - the user sees "the hint says Esc, but only the button works".
 * The plugin below is attached where the event actually lands.
 */
import { Plugin } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export type SourceEditKind = 'mermaid' | 'math';

export interface SourceEditEntry {
  kind: SourceEditKind;
  /**
   * The view this panel belongs to.
   *
   * The registry is module-level because the key handler is, and one webview can
   * hold more than one view - the mermaid/typing self-tests build a scratch
   * editor. Without this, a stale entry from another view could be mistaken for
   * the one the user is looking at, and Esc would close the wrong panel (or,
   * worse, nothing at all).
   */
  view: EditorView;
  /** The node's position; `undefined` once the view is detached from the doc. */
  getPos: () => number | undefined;
  nodeSize: () => number;
  close: () => void;
}

const entries = new Set<SourceEditEntry>();
/** Most recently opened, used when the selection is not inside any of them. */
let lastOpened: SourceEditEntry | null = null;

export function registerSourceEdit(entry: SourceEditEntry): void {
  entries.add(entry);
  lastOpened = entry;
}

export function unregisterSourceEdit(entry: SourceEditEntry): void {
  entries.delete(entry);
  if (lastOpened === entry) lastOpened = null;
}

/**
 * How many source editors are open right now - of one kind, or of all of them.
 *
 * The kind filter keeps the two callers' tests meaningful: a mermaid test that
 * asserts "one editor is open" must not be satisfied by an open formula.
 */
export function editingSourceCount(kind?: SourceEditKind): number {
  if (!kind) return entries.size;
  let count = 0;
  for (const entry of entries) if (entry.kind === kind) count += 1;
  return count;
}

/**
 * Close the source editor the selection is inside; failing that, the one opened
 * last. Returns whether anything was closed - the caller must not swallow Esc
 * when nothing was, or the key stops working everywhere else.
 *
 * One at a time on purpose: with two editors open (double-clicking two diagrams
 * does that), Esc closes the one the user is looking at rather than all of them.
 */
export function closeSourceEdit(view: EditorView, from: number, to: number): boolean {
  let insideSelection: SourceEditEntry | null = null;
  for (const entry of entries) {
    // Only this view's panels: see `SourceEditEntry.view`.
    if (entry.view !== view) continue;
    const pos = entry.getPos();
    if (typeof pos !== 'number') continue;
    if (from >= pos && to <= pos + entry.nodeSize()) {
      insideSelection = entry;
      break;
    }
  }
  const fallback = lastOpened && lastOpened.view === view ? lastOpened : null;
  const target = insideSelection ?? fallback;
  if (!target || !entries.has(target)) return false;
  target.close();
  return true;
}

/**
 * Esc = finish editing.
 *
 * Created per extension and added by each of them; both call the same shared
 * `closeSourceEdit`, so whichever handler runs first closes exactly one editor
 * and the other finds nothing left to do. Sharing one registry is what makes
 * that safe - two independent registries would close two editors on one Esc.
 */
export function sourceEditEscapePlugin(): Plugin {
  return new Plugin({
    props: {
      handleKeyDown: (view, event) => {
        if (event.key !== 'Escape') return false;
        const { from, to } = view.state.selection;
        if (!closeSourceEdit(view, from, to)) return false;
        event.preventDefault();
        return true;
      },
    },
  });
}

export interface SourceBarOptions {
  /** Extra class for the bar, so callers can style/query their own variant. */
  className?: string;
  hint: string;
  onDone: () => void;
  /** Omitted when the node cannot be deleted from the panel. */
  onDelete?: () => void;
  deleteLabel?: string;
}

export interface SourceBar {
  bar: HTMLElement;
  done: HTMLButtonElement;
  remove: HTMLButtonElement | null;
}

/**
 * The strip above a source panel: a hint on the left, actions on the right.
 *
 * The delete button is part of the panel rather than only of the full-window
 * viewer, because deleting is what the user reaches for right after deciding
 * the block is wrong - and hunting for a toolbar while reading the source is
 * the same "the control is somewhere else" problem the panel exists to solve.
 *
 * `mousedown` is suppressed on every button: pressing one would otherwise blur
 * the editor and drop the selection that tells the panel which node it edits.
 */
export function buildSourceBar(options: SourceBarOptions): SourceBar {
  const bar = document.createElement('div');
  bar.className = options.className ? `mle-source-bar ${options.className}` : 'mle-source-bar';

  const hint = document.createElement('span');
  hint.className = 'mle-source-hint';
  hint.textContent = options.hint;

  const actions = document.createElement('div');
  actions.className = 'mle-source-actions';

  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'mle-source-done';
  done.textContent = '完成';
  done.addEventListener('mousedown', event => event.preventDefault());
  done.addEventListener('click', options.onDone);

  actions.append(done);

  let remove: HTMLButtonElement | null = null;
  if (options.onDelete) {
    remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'mle-source-remove';
    remove.textContent = options.deleteLabel ?? '删除';
    remove.addEventListener('mousedown', event => event.preventDefault());
    remove.addEventListener('click', options.onDelete);
    actions.append(remove);
  }

  bar.append(hint, actions);
  return { bar, done, remove };
}
