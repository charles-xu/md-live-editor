import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const g = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  Range: dom.window.Range, DOMParser: dom.window.DOMParser, MutationObserver: dom.window.MutationObserver,
  XMLSerializer: dom.window.XMLSerializer, getComputedStyle: dom.window.getComputedStyle,
  KeyboardEvent: dom.window.KeyboardEvent, requestAnimationFrame: cb => setTimeout(cb, 0),
  cancelAnimationFrame: id => clearTimeout(id), getSelection: () => dom.window.getSelection(),
};
for (const [k, v] of Object.entries(g)) {
  try { globalThis[k] = v; } catch { Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); }
}
globalThis.ClipboardEvent = class ClipboardEvent extends dom.window.Event {
  constructor(type, init = {}) {
    super(type, init);
    this.clipboardData = init.clipboardData ?? { types: [], getData: () => '', setData: () => true, files: [], items: [] };
  }
};

const { createEditor } = await import('../dist/test/realEditor.js');
const { transformOfficeHtml } = await import('../dist/test/pasteNormalize.js');

/** Excel 复制区域时剪贴板上的真实形态。 */
const EXCEL = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
<!--StartFragment-->
<table class="xl65" border="0"><tr><td class=xl66 width=68 style='width:51pt'>术语</td><td class=xl66>定义</td></tr>
<tr><td>API</td><td><font color="#FF0000">应用程序接口</font></td></tr>
<tr><td>CLI</td><td>命令行接口</td></td></table>
<!--EndFragment--></body></html>`;

/** Word 表格：mso 样式、单元格里套 <p>、<b>/<i>、&nbsp;、<o:p>、<br>。 */
const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
<table class=MsoNormalTable border=1 style='border-collapse:collapse'>
<tr><td width=113 valign=top style='padding:.75pt'><p class=MsoNormal><b>字段</b><o:p></o:p></p></td>
<td width=227 valign=top><p class=MsoNormal><i>说明</i><o:p></o:p></p></td></tr>
<tr><td valign=top><p class=MsoNormal>key&nbsp;id<o:p></o:p></p></td>
<td valign=top><p class=MsoNormal>第一行<br>第二行<o:p></o:p></p></td></tr>
</table></body></html>`;

const MERGED = `<table border=1><tr><td rowspan=2 colspan=2>合并块</td><td>右</td></tr>
<tr><td>右下</td></tr><tr><td>a</td><td>b</td><td>c</td></tr></table>`;

function paste(html) {
  const warnings = [];
  const el = document.createElement('div');
  document.body.appendChild(el);
  const editor = createEditor(el, { mermaidTheme: 'default', mermaidLook: 'classic' }, {
    onDocumentChanged: () => {},
    onLinkClick: () => {},
    onPasteWarning: message => warnings.push(message),
  });
  editor.commands.setContent('', { contentType: 'markdown', emitUpdate: false });
  editor.commands.focus('start');
  editor.view.pasteHTML(html);
  const out = { markdown: editor.getMarkdown(), json: JSON.stringify(editor.getJSON()), warnings };
  editor.destroy();
  return out;
}

// ---- 纯函数层 ---------------------------------------------------------

test('无 th 的表会被提升首行为表头', () => {
  const result = transformOfficeHtml(MERGED);
  assert.match(result.html, /<th/);
});

test('已有 th 的表不动它', () => {
  const html = '<table><tr><th>列1</th><th>列2</th></tr><tr><td>1</td><td>2</td></tr></table>';
  const result = transformOfficeHtml(html);
  assert.equal(result.untouched, true);
  assert.equal(result.warnings.length, 0);
});

test('合并单元格必须报出来', () => {
  const result = transformOfficeHtml(MERGED);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /合并单元格/);
});

test('非表格内容原样返回', () => {
  const result = transformOfficeHtml('<p>普通段落</p>');
  assert.equal(result.untouched, true);
  assert.equal(result.html, '<p>普通段落</p>');
});

// ---- 端到端：真实粘贴管线 ---------------------------------------------

test('Excel 粘贴：内容零丢失且首行成表头', () => {
  const { markdown, json } = paste(EXCEL);
  assert.ok(/"table"/.test(json), `没识别成表格：${markdown}`);
  for (const needle of ['术语', '定义', 'API', '应用程序接口', 'CLI', '命令行接口']) {
    assert.ok(markdown.includes(needle), `丢失 ${needle}：${markdown}`);
  }
  // 关键回归：表头行必须是真内容，不能是空行。
  const lines = markdown.split('\n').filter(line => line.trim().startsWith('|'));
  assert.match(lines[0], /\|\s*术语\s*\|\s*定义\s*\|/, `表头不对：${markdown}`);
});

test('Word 粘贴：格式与换行都保住', () => {
  const { markdown } = paste(WORD);
  for (const needle of ['字段', '说明', '第一行', '第二行']) {
    assert.ok(markdown.includes(needle), `丢失 ${needle}：${markdown}`);
  }
  assert.ok(markdown.includes('**字段**'), `<b> 没变成粗体：${markdown}`);
  assert.ok(markdown.includes('*说明*'), `<i> 没变成斜体：${markdown}`);
  assert.ok(markdown.includes('<br>'), `单元格内换行丢了：${markdown}`);
  assert.ok(!markdown.includes('o:p'), `<o:p> 残留：${markdown}`);
  assert.ok(markdown.includes('key id') || markdown.includes('key\u00a0id'), `&nbsp; 处理异常：${markdown}`);
});

test('合并单元格：内容不丢，且明确警告用户', () => {
  const { markdown, warnings } = paste(MERGED);
  for (const needle of ['合并块', '右', '右下', 'a', 'b', 'c']) {
    assert.ok(markdown.includes(needle), `丢失 ${needle}：${markdown}`);
  }
  assert.equal(warnings.length, 1, `必须警告合并单元格被展平：${JSON.stringify(warnings)}`);
  assert.match(warnings[0], /GFM 管道表无法表达合并/);
});

test('粘贴出来的表能原样存回 Markdown 并再解析', () => {
  const first = paste(EXCEL);
  const roundTripped = paste(first.markdown);
  for (const needle of ['术语', 'API', '命令行接口']) {
    assert.ok(roundTripped.markdown.includes(needle), `二次往返丢失 ${needle}`);
  }
});
