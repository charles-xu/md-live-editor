/**
 * Apply content that the HOST owns, without touching the undo stack.
 *
 * `editor.commands.setContent()` always records a history step. That is wrong
 * for host-driven content (initial load, disk write, Git checkout, an agent
 * editing the file, our own write-back echo): the user's first Ctrl+Z would
 * jump the document back to a previous external state instead of undoing their
 * own keystroke. Measured in jsdom: after loading "原始文本" and appending text,
 * one Ctrl+Z produced an EMPTY document.
 *
 * TipTap exposes no history flag on its commands, so the transaction is built
 * directly and marked `addToHistory: false`.
 *
 * This lives in its own module so the product and the tests run the SAME code
 * path - a fix that only exists in main.ts cannot be regression-tested.
 */
import type { Editor } from '@tiptap/core';

export interface AppliedExternal {
  changed: boolean;
  /** False when the renderer already held this exact content. */
  rebuilt: boolean;
}

export function applyExternalContent(editor: Editor, markdownBody: string): AppliedExternal {
  const current = editor.getMarkdown();
  if (current === markdownBody) return { changed: false, rebuilt: false };

  const { from, to } = editor.state.selection;
  const parsed = editor.markdown?.parse(markdownBody);
  if (!parsed) {
    editor.commands.setContent(markdownBody, { contentType: 'markdown', emitUpdate: false });
    return { changed: true, rebuilt: true };
  }

  const node = editor.schema.nodeFromJSON(parsed);
  const tr = editor.state.tr
    .replaceWith(0, editor.state.doc.content.size, node.content)
    .setMeta('addToHistory', false)
    .setMeta('uiEvent', 'external-content');
  editor.view.dispatch(tr);

  // Keep the reader's position, clamped into the new document.
  const max = editor.state.doc.content.size;
  editor.commands.setTextSelection({
    from: Math.min(Math.max(0, from), max),
    to: Math.min(Math.max(0, to), max),
  });
  return { changed: true, rebuilt: true };
}
