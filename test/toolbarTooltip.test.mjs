/**
 * 工具栏悬停提示必须带上快捷键，且必须真的会显示出来。
 *
 * 回归：旧版只写了 `.mle-tb-btn[data-tooltip] { position: relative }`，
 * **没有 `::after`** —— 属性设了、样式写了，提示一次都没出现过。工具栏的全部
 * 意义是「让新手边点边学快捷键」，提示不出现等于这个功能不存在，而且静态检查
 * 也看不出来（属性在、类名在），只有断言「提示文本真的渲染」才抓得住。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const g = {
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
  requestAnimationFrame: cb => setTimeout(cb, 0),
  cancelAnimationFrame: id => clearTimeout(id),
};
for (const [k, v] of Object.entries(g)) {
  try { globalThis[k] = v; } catch { Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); }
}

const { createToolbar } = await import('../dist/test/toolbar.js');
const rawCss = readFileSync(new URL('../src/webview/theme.css', import.meta.url), 'utf8');

/**
 * 注释先剥掉再找规则。
 *
 * 仓库里的注释习惯是**引用选择器**解释「为什么这么写」（例如
 * 「为什么不是给 `.mle-toolbar` 加 justify-content: center」），
 * 于是 `indexOf('.mle-tb-row')` 会先命中注释里那次提及，随后取到的「声明体」
 * 是一段注释文本——测试报「缺少规则」，而规则其实好好地在下面。
 * 剥注释才能让这些文档性注释不影响断言。
 */
const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

/**
 * 取出包含 `selector` 的那条规则的声明体。
 * 选择器列表（`a::after,\nb::after { ... }`）与单选择器都要能取到，
 * 所以不能用「selector 紧跟 {」这种脆正则——规则常常以逗号开头续行。
 *
 * 要对**每个**出现位置都试：`.mle-tb-toggle` 会先命中
 * `.mle-tb-toggle[data-tooltip]`（那是另一个选择器，紧跟的不是 `{`），
 * 只看第一处就会返回 null，报「缺少规则」而规则明明在下一段。
 */
function ruleBody(selector) {
  let from = 0;
  for (;;) {
    const at = css.indexOf(selector, from);
    if (at < 0) return null;
    const open = css.indexOf('{', at);
    const close = css.indexOf('}', open);
    if (open < 0 || close < 0) return null;
    // 确认 `{` 与选择器之间只有空白或逗号续行的其它选择器（不是跨到了下一条规则）
    const between = css.slice(at + selector.length, open);
    if (/^[\s,]/.test(between) || between.trim() === '') return css.slice(open, close);
    from = at + selector.length;
  }
}

function build(buttons) {
  return createToolbar([{ name: '格式', buttons }], () => {});
}

test('每个按钮都带 data-tooltip，内容含按钮名与快捷键', () => {
  const handle = build([
    { id: 'bold', label: '加粗', hint: 'Ctrl+B', isActive: () => false, run: () => {} },
    { id: 'italic', label: '斜体', hint: 'Ctrl+I', isActive: () => false, run: () => {} },
  ]);
  const btn = handle.el.querySelector('[data-id="bold"]');
  const tip = btn.getAttribute('data-tooltip') ?? '';
  assert.match(tip, /加粗/, '提示必须含按钮名');
  assert.match(tip, /Ctrl\+B/, '提示必须含快捷键');
  handle.dispose();
});

test('CSS 真的有 ::after 呈现（不是只有 position: relative 的死代码）', () => {
  const shown = ruleBody('.mle-tb-btn[data-tooltip]::after');
  assert.ok(shown, '缺少 .mle-tb-btn[data-tooltip]::after 规则');
  // 提示文本通过 content: attr(data-tooltip) 从属性取，所以这条样式是必需的。
  assert.match(shown, /content:\s*attr\(data-tooltip\)/, '缺少 content: attr(data-tooltip)，提示永远不会显示');
  // hover 时必须真的可见。
  const hover = ruleBody('.mle-tb-btn[data-tooltip]:hover::after');
  assert.ok(hover, '缺少 hover 规则');
  assert.match(hover, /visibility:\s*visible/, 'hover 时提示没有变为可见');
  assert.match(hover, /opacity:\s*1/, 'hover 时提示没有变为不透明');
});

test('提示在按钮下方，且不吃点击', () => {
  const body = ruleBody('.mle-tb-btn[data-tooltip]::after');
  assert.ok(body, '找不到 ::after 规则');
  // 需求原话：「在按钮下提示这个按钮的快捷方式」——必须出现在按钮下方。
  assert.match(body, /top:\s*calc\(100%\s*\+\s*\d+px\)/, '提示必须定位在按钮下方（top: calc(100% + …)）');
  // 提示盖住按钮会吃掉 hover，按钮就再也点不动。
  assert.match(body, /pointer-events:\s*none/, '提示不能拦截鼠标事件');
});

test('首尾按钮的提示会被夹取，不溢出工具栏', () => {
  // 居中定位会让每组第一个/最后一个的提示超出容器。
  assert.match(css, /\.mle-tb-group\s*>\s*\.mle-tb-btn\[data-tooltip\]:first-child::after\s*\{[^}]*left:\s*0/,
    '每组第一个按钮的提示需要靠左对齐');
  assert.match(css, /\.mle-tb-group\s*>\s*\.mle-tb-btn\[data-tooltip\]:last-child::after\s*\{[^}]*right:\s*0/,
    '每组最后一个按钮的提示需要靠右对齐');
});

test('收起按钮也走同一套提示（不再用 title，避免两套出现速度/外观）', () => {
  const handle = build([{ id: 'bold', label: '加粗', hint: 'Ctrl+B', isActive: () => false, run: () => {} }]);
  const toggle = handle.el.querySelector('.mle-tb-toggle');
  assert.ok(toggle, '找不到收起按钮');
  assert.ok(toggle.getAttribute('data-tooltip'), '收起按钮也必须有 data-tooltip');
  assert.equal(toggle.getAttribute('title'), null, '不该同时留 title（两套提示会打架）');
  assert.match(css, /\.mle-tb-toggle\[data-tooltip\]::after/, '收起按钮的提示样式缺失');
  handle.dispose();
});

/**
 * 用户报「工具栏在左侧，大屏幕的时候不怎么方便」。修法是「居中行 + 行尾控件」
 * 两层结构，而且**两层缺一不可**：`justify-content: center` 写在
 * `.mle-toolbar` 上会被收起按钮的 `margin-left: auto` 完全抵消（auto 先吃掉全部
 * 剩余空间），按钮依旧贴左。所以这里同时钉住「行居中」与「收起按钮在行外」。
 */
test('CSS：居中行真的居中，且收起按钮留在行外贴右', () => {
  const row = ruleBody('.mle-tb-row');
  assert.ok(row, '缺少 .mle-tb-row 规则');
  assert.match(row, /justify-content:\s*center/, '按钮行必须居中，否则大屏上仍贴左侧');
  // min-width: 0 让这一行在窄窗口里可以被压缩，而不是把工具栏撑出横向滚动条。
  assert.match(row, /min-width:\s*0/, '居中行必须允许收缩');
  const toggle = ruleBody('.mle-tb-toggle');
  assert.ok(toggle, '缺少 .mle-tb-toggle 规则');
  assert.match(toggle, /margin-left:\s*auto/, '收起按钮要在最右（它必须留在居中行外面才成立）');
});
