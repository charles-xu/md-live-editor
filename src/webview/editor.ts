/**
 * TipTap composition for the live Markdown view.
 *
 * Dependency policy (learned from concretios/markdown-for-humans): every direct
 * `@tiptap/*` package is pinned to ONE exact version and ProseMirror is only
 * ever imported through `@tiptap/pm/*`. Never mix families - serialization and
 * selection mapping break in ways that look like data loss.
 *
 * `buildExtensions()` is shared with `roundtripHarness.ts`, so the extension set
 * the tests measure can never drift away from the one that ships.
 */
import { Editor, type EditorOptions } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';

import { Mermaid, configureMermaid } from './extensions/mermaid';
// 测试要断言「几张图正开着源码编辑」——那个计数在 mermaid 模块里，而测试只 import
// 这个入口（`dist/test/realEditor.js`）。从这里转出去，测试就不必再单独打一个 bundle。
export { editingMermaidCount } from './extensions/mermaid';
import { LiveImage } from './extensions/image';
import { PreservedHtml } from './extensions/preservedHtml';
import { TaskListInput } from './extensions/taskListInput';
import { FootnoteDef, FootnoteRef, FootnoteSyntax } from './extensions/footnotes';
import { MermaidNormalize } from './extensions/mermaidNormalize';
import { Spellcheck, DEFAULT_SPELL_STATE, type SpellState } from './extensions/spellcheck';
import { dispatchShortcut, type HostBridge, type ShortcutContext } from './shortcuts';
import { transformOfficeHtml } from './pasteNormalize';
import { TableControls } from './extensions/tableControls';
import { Toc } from './extensions/tableOfContents';
import { createSlashMenu } from './slashMenu';
import { createMathExtensions } from './extensions/math';
import { attachLowlightRefresh, deferredLowlight } from './extensions/deferredLowlight';
import { SearchHighlight } from './extensions/searchHighlight';
import { handleSourceKey } from './sourcePanelKeys';

// 测试要断言「几张公式正开着源码面板」——那个计数在 math 模块里，而测试只 import
// 这个入口（`dist/test/realEditor.js`）。与 `editingMermaidCount` 同样从这里转出去。
export { editingMathCount } from './extensions/math';

export interface EditorSettings {
  mermaidTheme: string;
  mermaidLook: 'classic' | 'neo' | 'neobrutalism' | 'redux';
}

export interface EditorCallbacks {
  onDocumentChanged: () => void;
  onLinkClick: (href: string) => void;
  /** A diagram failed to render. Surfaced to the host so it is not silent. */
  onRenderError?: (kind: string, source: string, message: string) => void;
  /** Host-side actions the shortcuts need but the renderer cannot do itself. */
  host?: HostBridge;
  toggleFocusMode?: () => void;
  toggleTypewriterMode?: () => void;
  /** Set false to leave keys to TipTap's defaults and VS Code. */
  typoraShortcuts?: boolean;
  /** Something about pasted content the user should be told about. */
  onPasteWarning?: (warning: string) => void;
  /** Spelling-check state (ignored words). Defaults to empty; missing = no ignore list. */
  spellState?: () => SpellState;
  /**
   * Only the INLINE formula case reaches this: double-clicking one opens the
   * anchored prompt at the formula (see `anchoredPrompt.ts`). A BLOCK formula
   * expands its own in-place panel instead, exactly like a mermaid diagram, so
   * it needs nothing from the caller.
   */
  onMathEdit?: (kind: 'inline' | 'block', latex: string, pos: number) => void;
  /** Called before a whole-block delete, so Undo can restore the caret position. */
  onBeforeBlockDelete?: () => void;
}

export function buildExtensions(
  settings: EditorSettings,
  mermaidNode: unknown = Mermaid,
  callbacks: EditorCallbacks = { onDocumentChanged: () => {}, onLinkClick: () => {} }
): NonNullable<EditorOptions['extensions']> {
  return [
    StarterKit.configure({
      // CodeBlockLowlight replaces it; registering both corrupts serialization.
      codeBlock: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: {
        // The host owns navigation: window.open inside a webview is a dead end.
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
      },
    }),
    CodeBlockLowlight.configure({ lowlight: deferredLowlight, defaultLanguage: null }),
    TableKit.configure({ table: { resizable: false, handleWidth: 5, cellMinWidth: 40 } }),
    // StarterKit has no task lists. Without these, `- [ ] 待办` is silently
    // mangled on the first save - caught by test/roundtrip.realEditor.test.mjs.
    TaskList,
    // TipTap 自带的 taskItem input rule 包不出合法结构，见该文件注释。
    TaskListInput,
    TaskItem.configure({ nested: true }),
    // marked 17 没有脚注支持，两个节点与 tokenizer 都得自带。
    FootnoteRef,
    FootnoteDef,
    FootnoteSyntax,
    // Math nodes are local (see extensions/math.ts): KaTeX is loaded on first
    // formula instead of living in the entry bundle. Double-clicking a BLOCK
    // formula expands its own source panel (like mermaid); an INLINE one asks
    // the caller for the anchored prompt.
    ...createMathExtensions({
      katexOptions: { throwOnError: false, output: 'htmlAndMathml' },
      callbacks: {
        onEditRequest: callbacks.onMathEdit,
        onBeforeDelete: () => callbacks.onBeforeBlockDelete?.(),
      },
    }),
    (mermaidNode as typeof Mermaid).configure({
      theme: settings.mermaidTheme,
      look: settings.mermaidLook,
      debounce: 250,
      onRenderError: (source, message) => callbacks.onRenderError?.('mermaid', source, message),
      onBeforeDelete: () => callbacks.onBeforeBlockDelete?.(),
    }),
    // Raw HTML blocks keep their own source text, so `<video>`, `<details>`,
    // `<div align="center">` and HTML comments survive a save instead of
    // silently vanishing the way they do in most WYSIWYG markdown editors.
    // 手敲围栏时走的是 CodeBlock 输入规则，生成的是 codeBlock 节点，永远没有
    // 预览；这一层把它归一成 mermaid 节点。
    MermaidNormalize,
    PreservedHtml,
    LiveImage,
    TableControls,
    Toc,
    createSlashMenu(),
    // 查找高亮：装饰而非 DOM 改动，所以既不进 Markdown 也不进撤销栈（与拼写
    // 波浪线同一条口径）。面板自己在 searchPanel.ts，这里只提供画高亮的能力。
    SearchHighlight,
    Spellcheck.configure({
      getState: callbacks.spellState ?? (() => DEFAULT_SPELL_STATE),
    }),
    Markdown.configure({ indentation: { style: 'space', size: 2 } }),
  ];
}

export function createEditor(
  element: HTMLElement,
  settings: EditorSettings,
  callbacks: EditorCallbacks
): Editor {
  configureMermaid({ theme: settings.mermaidTheme, look: settings.mermaidLook });

  const noopHost: HostBridge = {
    editLink: () => {},
    insertImage: () => {},
    toggleSourceMode: () => {},
    focusOutline: () => {},
    toggleSidebar: () => {},
  };

  const editor = new Editor({
    element,
    // Content is always pushed through setContent() so the markdown parser is
    // the single entry point; an empty doc beats a guessed one.
    content: '',
    extensions: buildExtensions(settings, Mermaid, callbacks),
    editorProps: {
      attributes: {
        class: 'mle-content',
        spellcheck: 'false',
        autocorrect: 'off',
        'aria-label': 'Markdown live editor',
      },
      handleKeyDown: (view, event) => {
        // 源码面板（mermaid / 公式）自己的按键先处理：那是**本扩展画的 UI**，
        // 与 Typora 键位开不开无关。Tab / Enter 在这里必须被认领 ——
        // contenteditable 的两个默认行为都会把源码编辑弄坏：
        //   - Tab 把焦点移到下一个可聚焦元素（也就是「完成」按钮）；
        //   - Enter 让 ProseMirror 切开当前文本块（图被切成两块，第二块掉到围栏外）。
        // 两者都有实测，见 sourcePanelKeys.ts 的头部注释。
        if (handleSourceKey(view, event as KeyboardEvent)) return true;
        if (callbacks.typoraShortcuts === false) return false;
        const ctx: ShortcutContext = {
          editor,
          host: callbacks.host ?? noopHost,
          toggleFocusMode: callbacks.toggleFocusMode ?? (() => {}),
          toggleTypewriterMode: callbacks.toggleTypewriterMode ?? (() => {}),
        };
        return dispatchShortcut(event as KeyboardEvent, ctx);
      },
      /**
       * Word and Excel put HTML on the clipboard with no `<th>` at all, and GFM
       * requires a header row. Without this the paste produced an empty header
       * row above the real first row. Also flags merged cells, which GFM cannot
       * represent. See pasteNormalize.ts for the measurements.
       */
      transformPastedHTML: (html) => {
        const result = transformOfficeHtml(html);
        for (const warning of result.warnings) callbacks.onPasteWarning?.(warning);
        return result.untouched ? html : result.html;
      },
      handleDOMEvents: {
        click: (_view, event) => {
          const target = event.target as HTMLElement | null;
          const anchor = target?.closest?.('a');
          if (!anchor) return false;
          if (!(event.ctrlKey || event.metaKey)) return false;
          const href = anchor.getAttribute('href');
          if (href) callbacks.onLinkClick(href);
          event.preventDefault();
          return true;
        },
      },
    },
  });

  editor.on('update', () => callbacks.onDocumentChanged());
  // Code highlighting loads on first sight of a code block; the deferred
  // stand-in refreshes the decorations once the grammars arrive.
  attachLowlightRefresh(editor);
  return editor;
}
