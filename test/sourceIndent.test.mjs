/**
 * 缩进算术（`src/webview/sourceIndent.ts`）。
 *
 * 这些边界是「两份手写实现迟早会分叉」的地方，所以逐条钉住：
 * 光标在行首、选区正好结束在换行符上、空行、以及缩进删完后光标该落在哪。
 *
 * 缩进单位是**空格**（用户要求：mermaid 源码用空格缩进，Tab 换成一个缩进宽度，
 * 免得手打多个空格）。宽度从**源码自己**读出来（`indentWidthFor`）：图的第一行是
 * 类型、顶格，往下各行的前导空格就是它在用的宽度；**正在编辑的那些行不算证据**
 * （否则会把自己上一笔读回来、越缩越深），读不出来就退回默认 2 —— 也就是用户说的
 * 「不能识别的情况下，默认 2 个空格，这样少敲空格次数」。没有设置项：文件本身已经
 * 回答了这个问题。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  DEFAULT_INDENT_SIZE,
  indentWidthFor,
  indentLines,
  insertTextAt,
  newlineIndentAt,
  outdentLines,
} = await import('../dist/test/sourceIndent.js');

/** 「光标落在第 n 行」的选区：`[行首, 行首+1]`（一行里的一个字符，够 lineStart/End 用了）。 */
function caretOnLine(text, lineIndex) {
  const lines = text.split('\n');
  let offset = 0;
  for (let i = 0; i < lineIndex; i += 1) offset += lines[i].length + 1;
  return { from: offset, to: offset + 1 };
}

/** 在第 n 行上按 Tab 时会用的宽度。 */
const widthEditing = (text, lineIndex = 0) => {
  const { from, to } = caretOnLine(text, lineIndex);
  return indentWidthFor(text, from, to);
};

test('缩进单位是空格，读不出宽度时默认两个（与 mermaid 官方示例一致）', () => {
  assert.equal(DEFAULT_INDENT_SIZE, 2);
  assert.equal(indentLines('a', 0, 1, 2).text, '  a');
  assert.equal(indentLines('a', 0, 1, 4).text, '    a');
  assert.equal(indentLines('a', 0, 1, 1).text, ' a');
});

test('宽度从**别的行**读出来：最小的正缩进就是一个层级', () => {
  // 第一行顶格是「图的类型」，往下各行的空格才是缩进。光标在图类型那一行（不在缩进行
  // 上）编辑时，缩进行就是证据。
  assert.equal(widthEditing('flowchart LR\n  A --> B', 0), 2);
  assert.equal(widthEditing('flowchart LR\n    A --> B', 0), 4);
  // 深层嵌套是同一个单位重复，所以最小那个才是「一个层级」。
  assert.equal(widthEditing('flowchart TD\n  A --> B\n    B --> C', 0), 2);
  assert.equal(widthEditing('flowchart TD\n   A --> B\n      B --> C', 0), 3);
  // 光标在第 2 行编辑时，第 3 行仍然是证据。
  assert.equal(widthEditing('flowchart TD\n      A --> B\n   B --> C', 1), 3);
});

test('正在编辑的那些行不算证据（否则会把上一笔读回来）', () => {
  // 只有一行缩进的图：光标就在那一行，没有别的证据 → 退回默认 2。
  // 这一条是「往返无损」的根：Tab 一次之后缩进变成 4，但证据里没有它，宽度仍是 2，
  // 于是 Shift+Tab 按 2 删回去。若不排除，删的会变成 4（实测过 2 → 4 → 6）。
  assert.equal(widthEditing('flowchart LR\n    A --> B', 1), DEFAULT_INDENT_SIZE);
});

test('读不出宽度时退回默认：新图、单行图、纯顶格、制表符', () => {
  assert.equal(widthEditing('flowchart LR'), DEFAULT_INDENT_SIZE, '只有一行');
  assert.equal(widthEditing(''), DEFAULT_INDENT_SIZE, '空文本（刚插入的图）');
  assert.equal(widthEditing('flowchart LR\nA --> B', 0), DEFAULT_INDENT_SIZE, '每一行都顶格');
  // 制表符的宽度属于编辑器而不是文件，读不出「这个文件用几个空格」。
  assert.equal(widthEditing('flowchart LR\n\tA --> B', 0), DEFAULT_INDENT_SIZE);
  assert.equal(widthEditing('flowchart LR\n  A --> B\n\tB --> C', 0), DEFAULT_INDENT_SIZE, '有一行用制表符');
  // 缩进深得不像一个层级，多半是手工对齐的续行，不认。
  assert.equal(widthEditing('flowchart LR\n          A --> B', 0), DEFAULT_INDENT_SIZE);
});

test('只有空白的行不参与识别（它是残留，不是对齐基准）', () => {
  // 一个「缩进过的空行」若被当成证据，整块的宽度会被它拖下去 —— 而且 Tab 自己刚
  // 在空行上插的两个空格会被读回来当成单位，于是 2 → 4 → 6 一路涨。
  assert.equal(widthEditing('flowchart LR\n \n    A --> B', 0), 4);
});

test('宽度决定 Tab 插入几个空格，Shift+Tab 用同一个数', () => {
  assert.equal(indentLines('a', 0, 1, 4).text, '    a');
  // Shift+Tab 必须删掉**同样的宽度**，否则一次 Tab+Shift+Tab 往返就不回到原处。
  assert.equal(outdentLines('    a', 1, 1, 4).text, 'a');
  assert.equal(outdentLines('  a', 1, 1, 2).text, 'a');
});

test('宽度写坏了也不至于让 Tab 变空操作', () => {
  // NaN / 0 / 负数都不该让 Tab 什么都不插 —— 那会表现成「按键坏了」。
  for (const bad of [0, -3, NaN, Infinity]) {
    assert.equal(indentLines('a', 0, 1, bad).text, '  a', `${bad} 该退回默认`);
  }
});

test('上界：宽度再大也只吃 8 格', () => {
  assert.equal(indentLines('a', 0, 1, 99).text, '        a');
});

test('光标在行中间：整行被缩进，光标跟着右移一个宽度', () => {
  const text = 'flowchart LR\n  A --> B';
  const from = text.indexOf('A');
  const patch = indentLines(text, from, from, 2);
  assert.equal(patch.text, 'flowchart LR\n    A --> B');
  assert.equal(patch.from, from + 2, '光标仍在 A 之前');
  assert.equal(patch.replacement, '    A --> B', '替换段是行首到行尾');
});

test('跨多行选区：每行各加一个宽度', () => {
  const text = 'a\nb\nc';
  const patch = indentLines(text, 0, text.length, 2);
  assert.equal(patch.text, '  a\n  b\n  c');
  assert.equal(patch.from, 2);
  assert.equal(patch.to, text.length + 6, '选区末端随三行一起右移');
});

test('选区正好结束在换行符上：下一行不算在内', () => {
  // 选中 `a\n`（偏移 0…2）就是「只选了第一行」。把第二行也算进去会让用户看到
  // 「选中两行却缩进了三行」——所以 lineEndAt 在 `to-1` 是换行符时回退一格。
  const text = 'a\nb\nc';
  assert.equal(indentLines(text, 0, 2, 2).text, '  a\nb\nc');
  // 真的要两行时，选区末端落在第二行的字符上（0…3 = `a\nb`）。
  assert.equal(indentLines(text, 0, 3, 2).text, '  a\n  b\nc');
});

test('选中的空行不缩进，但光标落在空行上时缩进（刚回车那一行）', () => {
  // 多行选区里的空行不留行尾空白。
  assert.equal(indentLines('a\n\nb', 0, 4, 2).text, '  a\n\n  b');
  // 用户报的那一条：回车新起一行、按 Tab 没反应。光标在空行上时就该缩进 ——
  // 那一行正是准备打字的行。
  assert.equal(indentLines('a\n', 2, 2, 2).text, 'a\n  ');
  assert.equal(indentLines('a\nb', 2, 2, 2).text, 'a\n  b');
});

test('反缩进：优先吃掉一个制表符，其次最多一个宽度', () => {
  assert.equal(outdentLines('\ta', 1, 1, 2).text, 'a', '一个制表符算一个层级');
  assert.equal(outdentLines('  a', 2, 2, 2).text, 'a');
  assert.equal(outdentLines(' a', 1, 1, 2).text, 'a');
  // 三个空格是「用户自己排的版」，只吃掉一个宽度（两个）：一次一个层级。
  assert.equal(outdentLines('   a', 3, 3, 2).text, ' a');
});

test('反缩进：没有可删的层级时文本不变，光标也不动', () => {
  const patch = outdentLines('a', 0, 1, 2);
  assert.equal(patch.text, 'a');
  assert.equal(patch.from, 0);
  assert.equal(patch.to, 1);
});

test('反缩进：光标在行首那段缩进里时贴到行首，不会变成负数', () => {
  const patch = outdentLines('  a', 0, 3, 2);
  assert.equal(patch.text, 'a');
  assert.equal(patch.from, 0, '光标被夹在行首');
  assert.equal(patch.to, 1);
});

test('Tab 一次、Shift+Tab 一次，往返回到原处（宽度必须严格一致）', () => {
  const original = 'flowchart LR\nA --> B';
  const width = widthEditing(original, 1);
  const at = original.indexOf('A');
  const in1 = indentLines(original, at, at, width);
  const out1 = outdentLines(in1.text, in1.from, in1.from, width);
  assert.equal(out1.text, original, '往返必须无损');
  assert.equal(out1.from, at, '光标也回到原处');
});

test('已经缩进四格的图，再 Tab 一层是八格，往返仍无损', () => {
  // 宽度取自**别的行**：图里有两行缩进，光标在其中一行时，另一行就是证据。
  const original = 'flowchart TD\n    A --> B\n    B --> C';
  const width = widthEditing(original, 1);
  assert.equal(width, 4);
  const at = original.indexOf('A');
  const in1 = indentLines(original, at, at, width);
  assert.equal(in1.text, 'flowchart TD\n        A --> B\n    B --> C', '加一层是 8 格，不是 6');
  const out1 = outdentLines(in1.text, in1.from, in1.from, width);
  assert.equal(out1.text, original, '往返无损');
});

test('回车继承上一行的缩进（原样复制，不是「一个层级」）', () => {
  // 用户要求：「回车换行时，继承上一行的缩进」。复制的是**这一行自己的**前导空白，
  // 因为上一行可能本来就在两层里（subgraph / loop 体内），「加一个层级」是错的量。
  assert.equal(newlineIndentAt('flowchart LR\n  A --> B', 14), '\n  ', '光标在缩进行里');
  assert.equal(newlineIndentAt('flowchart LR\n    A --> B', 16), '\n    ');
  assert.equal(newlineIndentAt('flowchart LR\nA --> B', 13), '\n', '上一行没有缩进就不加');
  // 光标落在行尾而不是行中：同样复制这一行的缩进，位置不影响结果。
  assert.equal(newlineIndentAt('flowchart LR\n  A --> B', 22), '\n  ');
  // 越界的偏移被夹进文本，不抛错（面板偶尔会拿到还没同步的旧偏移）。
  assert.equal(newlineIndentAt('flowchart LR\n  A --> B', 99), '\n  ');
  // 行中间的光标也一样 —— 按列取（只复制光标左边的空格）会让 Enter 随按下位置变脸。
  assert.equal(newlineIndentAt('flowchart LR\n      A --> B', 17), '\n      ');
  // 缩进里混着制表符时原样带走：旧文件用制表符，新行也随它的写法。
  assert.equal(newlineIndentAt('flowchart LR\n\tA --> B', 14), '\n\t');
  assert.equal(newlineIndentAt('flowchart LR\n \tA --> B', 15), '\n \t');
});

test('回车在文档最开头（前面没有行）只加一个换行', () => {
  assert.equal(newlineIndentAt('flowchart LR', 0), '\n', '顶格的第一行没有缩进可继承');
  assert.equal(newlineIndentAt('', 0), '\n', '空文档');
});

test('插入的换行把光标放到新行缩进之后', () => {
  // 光标在 `B` 之前，回车 → 新行继承四格缩进，光标落在缩进之后（可以直接打字）。
  const text = 'flowchart LR\n    A --> B';
  const at = text.indexOf('B');
  const patch = insertTextAt(text, at, at, newlineIndentAt(text, at));
  assert.equal(patch.text, 'flowchart LR\n    A --> \n    B', '新行带着四格缩进');
  assert.equal(patch.text.slice(0, patch.from), 'flowchart LR\n    A --> \n    ', '光标在缩进之后');
  assert.equal(patch.from, patch.to, '光标是收起的');
  assert.equal(patch.replacement, '\n    ', '替换段就是插入的那一段');
});

test('patch.text 与 patch.replacement 是两回事（这一条曾经写错过）', () => {
  // 用 `text.slice(sliceFrom, sliceTo)` 去取替换段会拿到「加了两格之后又按
  // 原长度切的」那一段，每行少最后两个字符 —— 实测过缩进后行尾字符消失。
  const text = 'flowchart LR\n  A --> B';
  const patch = indentLines(text, text.indexOf('A'), text.indexOf('A'), 2);
  assert.notEqual(patch.text.slice(patch.sliceFrom, patch.sliceTo), patch.replacement);
  assert.ok(patch.text.includes(patch.replacement), '替换段必须原样出现在新文本里');
});
