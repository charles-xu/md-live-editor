/**
 * Text index for the in-editor find/replace panel.
 *
 * The panel cannot search the DOM. What it must produce in the end is a pair
 * of DOCUMENT POSITIONS - to select a hit, and to replace it - and
 * `doc.textContent` throws that mapping away. Searching the rendered DOM
 * instead would also match the mermaid preview's SVG labels, the `[toc]` list
 * and the table control bar: chrome the user is not searching.
 *
 * So the document is flattened once per search into:
 *   - `text`      every text node's characters, in document order;
 *   - `positions` the document position of each character, with `-1` marking
 *                 the separator inserted between two top-level blocks.
 *
 * Block boundaries become `\n` so a paragraph's last word and the next
 * paragraph's first word cannot run together into a false match (a search for
 * 「档内」 matching 「…文档」 + 「内容…」).
 *
 * A match that TOUCHES a separator is dropped rather than translated:
 * replacing it would span two blocks, and a cross-block `insertText` merges
 * the paragraphs - a structural edit the user did not ask for, produced by a
 * search they did not think of as structural. A phrase spread over two
 * blocks also has no single document range that means "that phrase", so there
 * is nothing honest to select.
 *
 * Positions: `block.descendants` reports positions relative to the block's
 * own content, so the top-level `offset` plus one (the position just inside
 * the block) is added here, once, where the index is built. Nothing needs the
 * schema, which is what lets the tests run this against a real editor's
 * `state.doc`.
 */
import type { Node as PMNode } from '@tiptap/pm/model';

export interface SearchIndex {
  text: string;
  /** One entry per character of `text`; `-1` marks a block separator. */
  positions: number[];
}

/** Character used between blocks. Never a character of the document itself. */
const SEPARATOR = '\n';

export function buildSearchIndex(doc: PMNode): SearchIndex {
  let text = '';
  const positions: number[] = [];

  doc.forEach((block, offset) => {
    // Between blocks only - a separator before the first one would make every
    // offset in the document sit one character off the truth.
    if (positions.length > 0) {
      text += SEPARATOR;
      positions.push(-1);
    }
    const blockStart = offset + 1;
    block.descendants((node, position) => {
      if (!node.isText) return true;
      const value = node.text ?? '';
      text += value;
      for (let index = 0; index < value.length; index += 1) {
        positions.push(blockStart + position + index);
      }
      return true;
    });
  });

  return { text, positions };
}

export interface DocRange {
  from: number;
  to: number;
}

/**
 * Translate a text range (half-open, offsets into `index.text`) into a
 * document range, or null when it crosses a block boundary.
 */
export function rangeToDoc(index: SearchIndex, from: number, to: number): DocRange | null {
  if (from < 0 || to > index.positions.length || from >= to) return null;
  let start = -1;
  let end = -1;
  for (let at = from; at < to; at += 1) {
    const position = index.positions[at];
    if (position < 0) return null;
    if (start < 0) start = position;
    // Positions inside one block are consecutive, so the last one plus one is
    // the end of the match; anything else would mean the guard above missed a
    // separator.
    if (end >= 0 && position !== end + 1) return null;
    end = position;
  }
  return start < 0 ? null : { from: start, to: end + 1 };
}

/**
 * Find the text offset that a document position corresponds to - the inverse
 * of `rangeToDoc` for a single point.
 *
 * Used to start a fresh search at the caret and to decide which hit is
 * "current" after the document changed under the panel. The nearest preceding
 * character wins, so a caret between two blocks lands at the end of the first
 * one rather than at the start of the next.
 */
export function docToOffset(index: SearchIndex, position: number): number {
  let best = 0;
  for (let at = 0; at < index.positions.length; at += 1) {
    const candidate = index.positions[at];
    if (candidate < 0) continue;
    if (candidate <= position) best = at;
    else break;
  }
  return best;
}
