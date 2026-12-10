/**
 * Raw HTML kept verbatim.
 *
 * Without this node, `<div align="center">`, `<video>`, `<details>` or an HTML
 * comment disappears the moment the document is re-serialized, because the
 * schema has no place for it. Storing the block's own source text as a
 * `code: true` block means:
 *   - parsing keeps every byte (no tag is interpreted);
 *   - serialization emits exactly what was stored;
 *   - the user can still edit the markup in place, like Typora's HTML block.
 *
 * TOKEN NAME WARNING: the renderer parses with **marked**, whose block token is
 * `html`. markdown-it calls the same thing `html_block`. The host-side modules
 * (`lossGuard`, `blockStitch`) use markdown-it and therefore say `html_block`;
 * this file must say `html`. Getting it wrong silently routes HTML to the
 * default paragraph path and the tags disappear.
 *
 * CommonMark ends an HTML block at a blank line, so
 * `<div align="center">\n\ncontent\n\n</div>` legitimately arrives as three
 * tokens: two `html` blocks with a paragraph between them. Each is preserved
 * byte-for-byte, which is what the round-trip needs.
 */
import { Node, mergeAttributes } from '@tiptap/core';

export const PreservedHtml = Node.create({
  name: 'preservedHtml',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,

  parseHTML() {
    return [{ tag: 'div[data-preserved-html]', preserveWhitespace: 'full' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-preserved-html': 'true', class: 'mle-preserved-html' }),
      0,
    ];
  },

  markdownTokenName: 'html',

  /**
   * marked follows CommonMark strictly: `<video src="a.mp4"></video>` on one
   * line is NOT an HTML block (type 7 requires the opening tag to be alone on
   * the line), so it arrives as a paragraph whose only content is inline HTML -
   * and the paragraph serializer then DROPS it. Measured: the whole video tag
   * disappeared from the file.
   *
   * This tokenizer promotes a complete element written on a single line into an
   * `html` block so `preservedHtml` can keep it. Returning undefined leaves
   * marked's own rules in charge, so nothing else changes.
   */
  markdownTokenizer: {
    name: 'html',
    level: 'block',
    start: (src: string) => {
      const index = src.indexOf('<');
      return index < 0 ? -1 : index;
    },
    // TipTap's contract is `tokenize(src, tokens, helpers)` returning a token
    // with `type` and `raw`; naming the field `tokenizer` is silently ignored.
    tokenize: (src: string) => {
      const lineEnd = src.indexOf('\n');
      const firstLine = lineEnd === -1 ? src : src.slice(0, lineEnd);
      const match = /^ {0,3}<([a-zA-Z][A-Za-z0-9-]*)\b([^<>]*)>\s*<\/\1>\s*$/.exec(firstLine);
      if (!match) return undefined;
      const raw = lineEnd === -1 ? firstLine : `${firstLine}\n`;
      return { type: 'html', raw, text: firstLine, block: true };
    },
  },

  parseMarkdown: (token, helpers) => {
    // Inline HTML (`<mark>` inside a paragraph) is NOT ours: claiming it would
    // split the paragraph into blocks and destroy the sentence.
    if (token.type !== 'html' || token.inl === true) return [];
    // marked's `raw`/`text` carry the block's trailing newlines. The serializer
    // supplies block separation, so keeping them compounds blank lines on every
    // save - the round-trip stops being idempotent.
    const text = (token.text ?? token.raw ?? '').replace(/\s+$/, '');
    if (text.trim().length === 0) return [];
    return helpers.createNode('preservedHtml', {}, [helpers.createTextNode(text)]);
  },

  // Verbatim: no fence, no indent, no trailing-newline policy.
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content || [], '\n'),
});
