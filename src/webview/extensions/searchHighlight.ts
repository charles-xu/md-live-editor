/**
 * Search highlights, and the edits the find panel performs.
 *
 * A ProseMirror DECORATION, not DOM surgery: highlights must never reach the
 * Markdown or the undo stack (the same rule the spelling squiggle follows), and
 * the decorations have to be rebuilt from the document on every change or they
 * drift onto the wrong words the moment the user types.
 *
 * The matches are stored on the plugin state rather than closed over in a
 * module variable because a decoration set is only valid for the document it
 * was built against. On every transaction the ranges are REMAPPED through the
 * step map: a highlight that survived the edit it sat next to is remapped to
 * where that text went, and one whose text was deleted is dropped. Keeping the
 * old `from`/`to` instead is how a highlight ends up pointing at a different
 * word after one keystroke.
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';

export interface SearchHighlightState {
  /** The ranges currently highlighted, in document order. */
  ranges: Array<{ from: number; to: number }>;
  /** Index of the "current" match - styled differently from the rest. */
  current: number;
}

const EMPTY: SearchHighlightState = { ranges: [], current: -1 };

const searchHighlightKey = new PluginKey<SearchHighlightState>('mle-search-highlight');

interface Meta {
  ranges: Array<{ from: number; to: number }>;
  current: number;
}

/** Set (or clear, with an empty list) the highlighted ranges. */
export function setSearchHighlights(
  view: { state: EditorState; dispatch: (tr: Transaction) => void },
  ranges: Array<{ from: number; to: number }>,
  current: number
): void {
  view.dispatch(view.state.tr.setMeta(searchHighlightKey, { ranges, current } satisfies Meta));
}

function decorationsFor(doc: PMNode, ranges: Array<{ from: number; to: number }>, current: number): DecorationSet {
  if (ranges.length === 0) return DecorationSet.empty;
  const decorations = ranges
    .filter(range => range.from < range.to && range.to <= doc.content.size)
    .map((range, index) =>
      Decoration.inline(range.from, range.to, {
        class: index === current ? 'mle-find-hit is-current' : 'mle-find-hit',
      })
    );
  return DecorationSet.create(doc, decorations);
}

export const SearchHighlight = Extension.create({
  name: 'searchHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin<SearchHighlightState>({
        key: searchHighlightKey,
        state: {
          init: () => EMPTY,
          apply(tr, value) {
            const meta = tr.getMeta(searchHighlightKey) as Meta | undefined;
            if (meta) return { ranges: meta.ranges, current: meta.current };
            if (!tr.docChanged) return value;
            // Remap: text that moved keeps its highlight, text that was
            // deleted loses it. `mapResult(...).deleted` is the honest answer
            // for a range whose content is gone, and a range that shrank to
            // nothing highlights nothing.
            let dropped = 0;
            const ranges: Array<{ from: number; to: number }> = [];
            let current = value.current;
            value.ranges.forEach((range, index) => {
              const from = tr.mapping.mapResult(range.from, 1);
              const to = tr.mapping.mapResult(range.to, -1);
              if (from.deleted || to.deleted || from.pos >= to.pos) {
                if (index < value.current) dropped += 1;
                return;
              }
              ranges.push({ from: from.pos, to: to.pos });
            });
            if (ranges.length === 0) return EMPTY;
            current = Math.max(0, Math.min(ranges.length - 1, current - dropped));
            return { ranges, current };
          },
        },
        props: {
          decorations(state) {
            const value = searchHighlightKey.getState(state) ?? EMPTY;
            return decorationsFor(state.doc, value.ranges, value.current);
          },
        },
      }),
    ];
  },
});
