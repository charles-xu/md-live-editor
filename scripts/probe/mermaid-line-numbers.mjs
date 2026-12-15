/**
 * 探针：mermaid 源码面板的行号。
 *
 * 用户 2026-12-15 要的：「那个 mermaid 编辑视图里加下行号，方便定位问题」——
 * mermaid 的语法错误报「第 N 行」，没有行号就得自己数。
 *
 * 这个功能唯一真正会坏的地方是**对齐**：行号列和源码是两列，只要字体、行高、
 * white-space 有一处不同步，第 N 个数字就会对到第 N+1 行上去，而看起来「像是
 * 对的」——这种错比没有行号更糟。所以判据的核心不是「出现了数字」，而是
 * **每个行号数字的竖直位置与它那一行源码一致**。
 *
 * 判据：
 *   1. 展开源码后出现行号列，个数等于源码行数；
 *   2. 逐个核对：第 N 个行号的基线落在第 N 行文字上（误差 ≤ 1px）；
 *   3. 改源码增删行后，行号跟着变（不是只在展开时算一次）；
 *   4. 预览态整块源码隐藏，行号不单独露出来；
 *   5. 行号不参与文本选择（复制源码时不该混进数字）；
 *   6. 工具条仍在两栏上方独占一行——分栏最容易把工具条挤成一栏；
 *   7. 超长行不折行，它下面的行号不被挤下去（折行会让后续行号整体偏移）。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const source = [
  'sequenceDiagram',
  '    participant PKI',
  '    participant TSP',
  '    TSP->>PKI: Download CRLs',
  '    PKI->>TSP: Return CRLs',
].join('\n');

/**
 * 第二块图：**含一条超长行**。
 *
 * 折行是行号功能唯一会静默毁掉对齐的另一条路径——一条逻辑行排成两行时，它下面
 * 所有行号都高出一整行（实测偏 18px），而画面看起来只是「数字略微错位」。产品
 * 的选择是源码不折行、横向滚动（见 `theme.css` 里 `code` 的 `overflow-x: auto`），
 * 所以这里要量的是：超长行**没有**把它下面的行号挤下去。
 *
 * 行足够长，1000px 宽的面板也放不下，否则这条用例在默认窗口里根本不会触发。
 */
const longSource = [
  'graph TD',
  `    A[${'这是一段刻意写得很长的标签，用来逼出横向滚动而不是折行'.repeat(4)}] --> B`,
  '    B --> C',
  '    C --> D',
].join('\n');

const content = [
  '# 带行号的图', '',
  '```mermaid', source, '```', '',
  '```mermaid', longSource, '```', '',
  ...Array.from({ length: 12 }, (_, i) => `填充段落 ${i + 1}，让文档长过一屏。`, ''),
].join('\n');

const options = {
  blankLines: 'preserve', imageFolder: 'assets', mermaidTheme: 'redux-color', mermaidLook: 'neo',
  fontFamily: '', fontSize: 0, lineHeight: 0, paragraphSpacing: 0,
  spellWords: [], spellFlag: [], minimalEditThreshold: 32768,
};

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(path.join(DIST, 'webview.css')).href}">
<style>body{margin:0;overflow:hidden;width:100%;height:100%}</style></head><body>
<div id="live-editor"></div>
<script>
window.acquireVsCodeApi = function () {
  let state;
  return {
    postMessage: function (message) {
      if (message && message.type === 'ready') {
        setTimeout(function () {
          window.dispatchEvent(new MessageEvent('message', { data: {
            type: 'init', protocolVersion: message.protocolVersion,
            viewGeneration: message.viewGeneration, documentVersion: 1,
            resourceBase: '', loss: null,
            options: ${JSON.stringify(options)},
            content: ${JSON.stringify(content)},
          } }));
        }, 40);
      }
    },
    getState: function () { return state; },
    setState: function (value) { state = value; },
  };
};
</script>
<script type="module" src="${pathToFileURL(path.join(DIST, 'webview.js')).href}"></script>
</body></html>`;

let failures = 0;

await withBrowser({ html, width: 1000, height: 700, label: "mermaid-lines" }, async ({ evaluate, waitFor, send }) => {
  await waitFor(`!!document.querySelector('.mle-mermaid-wrap')`, { what: '渲染出 mermaid 块' });
  const expectedLines = source.split('\n').length;
  console.log(`  环境自检：源码 ${expectedLines} 行`);

  // 预览态：行号不能单独露出来。
  const inPreview = await evaluate(`(() => {
    const lines = document.querySelector('.mle-source-lines');
    const src = document.querySelector('.mle-mermaid-source');
    return {
      linesDisplay: lines ? getComputedStyle(lines).display : null,
      sourceDisplay: src ? getComputedStyle(src).display : null,
    };
  })()`);
  failures += report(
    '预览态下源码与行号一起隐藏',
    inPreview.sourceDisplay === 'none',
    `source=${inPreview.sourceDisplay} lines=${inPreview.linesDisplay}`
  );

  // 双击展开源码。
  await evaluate(`document.querySelector('.mle-mermaid-preview').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await new Promise(r => setTimeout(r, 400));

  const opened = await evaluate(`(() => {
    const src = document.querySelector('.mle-mermaid-source');
    const lines = document.querySelector('.mle-source-lines');
    const code = src?.querySelector('code');
    return {
      sourceDisplay: src ? getComputedStyle(src).display : null,
      hasLines: !!lines,
      lineText: lines ? lines.textContent : null,
      codeText: code ? code.textContent : null,
    };
  })()`);
  requireEnv(opened.sourceDisplay !== 'none', '双击后源码没有展开，探针环境不成立');

  const numbers = (opened.lineText ?? '').split('\n');
  failures += report(
    `行号个数 = 源码行数（${expectedLines}）`,
    numbers.length === expectedLines,
    `实际 ${numbers.length} 行：${JSON.stringify(opened.lineText)}`
  );
  failures += report(
    '行号从 1 连续递增',
    numbers.every((n, i) => n === String(i + 1)),
    JSON.stringify(numbers)
  );

  /**
   * 对齐：把每一行源码的文字放进 Range 量它的 rect，与行号列里对应的那一行比。
   *
   * 行号列是 `white-space: pre` 的一段文本，行与行之间没有元素可量；做法是给
   * 每个数字也造一个 Range，取它第 N 行的 rect——两者都用 Range，量的是同一套
   * 排版结果，字体行高有偏差就会立刻现形。
   */
  const alignment = await evaluate(`(() => {
    const linesEl = document.querySelector('.mle-source-lines');
    const codeEl = document.querySelector('.mle-mermaid-source code');
    if (!linesEl || !codeEl) return { error: 'missing' };
    const numbers = linesEl.textContent.split('\\n');
    const text = codeEl.textContent;
    // 每个源码行在 code 文本里的起始偏移。
    const starts = [];
    let at = 0;
    for (const line of text.split('\\n')) { starts.push(at); at += line.length + 1; }

    const rectOf = (el, textNode, offset) => {
      const range = document.createRange();
      range.setStart(textNode, offset);
      range.setEnd(textNode, Math.min(offset + 1, textNode.textContent.length));
      return range.getBoundingClientRect().top;
    };
    // 行号列只有一个文本节点，第 N 个数字的起始偏移。
    const linesNode = linesEl.firstChild;
    const codeNode = codeEl.firstChild;
    if (!linesNode || !codeNode) return { error: 'no-text-node' };

    let lineOffset = 0;
    const deltas = [];
    for (let n = 0; n < numbers.length; n += 1) {
      const numTop = rectOf(linesEl, linesNode, lineOffset);
      const codeTop = rectOf(codeEl, codeNode, starts[n]);
      deltas.push(Math.round(numTop - codeTop));
      lineOffset += numbers[n].length + 1;
    }
    return { deltas };
  })()`);

  requireEnv(!alignment.error, `量不到对齐：${alignment.error}`);
  const worst = Math.max(...alignment.deltas.map(Math.abs));
  console.log(`  逐行偏差：${JSON.stringify(alignment.deltas)}`);
  failures += report('每个行号都落在它那一行上（偏差 ≤ 1px）', worst <= 1, `最大偏差 ${worst}px`);

  // 工具条仍在行号与源码的**上方**、横跨整个面板。
  //
  // 这条防的是布局退化：源码区从 `block` 改成分栏后，工具条成了同一个容器的
  // 第三个子元素。用 flex 时它会被当成一栏挤到左边（实测变成
  // 「工具条 | 行号 | 源码」并排，「删除图表」按钮跑到源码左侧）；网格加一条
  // `grid-column: 1 / -1` 才让它独占一行。量三件事即可戳穿这两种坏法。
  const barLayout = await evaluate(`(() => {
    const src = document.querySelector('.mle-mermaid-source');
    const bar = src?.querySelector('.mle-source-bar');
    const lines = src?.querySelector('.mle-source-lines');
    const code = src?.querySelector('code');
    if (!src || !bar || !lines || !code) return { error: 'missing' };
    const s = src.getBoundingClientRect(), b = bar.getBoundingClientRect();
    const l = lines.getBoundingClientRect();
    const cs = getComputedStyle(src);
    // 与**内容盒**比：pre 自带左右内边距，工具条按内容盒铺满就已经是「横跨
    // 整个面板」了。拿外框宽去比会永远差两个内边距（实测 818 vs 794）。
    const contentWidth = s.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const contentLeft = s.left + parseFloat(cs.paddingLeft);
    return {
      barWidth: Math.round(b.width), contentWidth: Math.round(contentWidth),
      barBottom: Math.round(b.bottom), linesTop: Math.round(l.top),
      barLeft: Math.round(b.left), contentLeft: Math.round(contentLeft),
    };
  })()`);
  requireEnv(!barLayout.error, `量不到工具条：${barLayout.error}`);
  failures += report(
    '工具条横跨整个源码面板（不是被挤成一栏）',
    barLayout.barWidth >= barLayout.contentWidth - 2
      && Math.abs(barLayout.barLeft - barLayout.contentLeft) <= 2,
    JSON.stringify(barLayout)
  );
  failures += report(
    '工具条在行号与源码上方，不与它们并排',
    barLayout.barBottom <= barLayout.linesTop + 1,
    `barBottom=${barLayout.barBottom} linesTop=${barLayout.linesTop}`
  );

  // 行号不参与文本选择：选中全部源码，复制出来的文字里不该有数字。
  const selected = await evaluate(`(() => {
    const codeEl = document.querySelector('.mle-mermaid-source code');
    const range = document.createRange();
    range.selectNodeContents(codeEl);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const text = sel.toString();
    sel.removeAllRanges();
    return text;
  })()`);
  failures += report(
    '选中源码不会带上行号',
    !/^\s*1\s*sequenceDiagram/.test(selected) && selected.startsWith('sequenceDiagram'),
    `选中内容开头=${JSON.stringify(selected.slice(0, 30))}`
  );

  // 改源码增行：行号要跟着变，且重新对齐。
  //
  // 走真实回车而不是 `execCommand('insertText', '\n')`：后者在 contenteditable 里
  // 既不触发 ProseMirror 的输入规则，也不会让 NodeView 的 `update` 跑起来——
  // 实测 `code.textContent` 仍是 1 行，于是「行号没变」这个结论是假的。
  await evaluate(`(() => {
    const codeEl = document.querySelector('.mle-mermaid-source code');
    const node = codeEl.firstChild;
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStart(node, 'sequenceDiagram'.length);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    document.querySelector('.mle-content').focus();
    return true;
  })()`);
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r',
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
  });
  await new Promise(r => setTimeout(r, 500));

  const grown = await evaluate(`(() => {
    const lines = document.querySelector('.mle-source-lines');
    const code = document.querySelector('.mle-mermaid-source code');
    return {
      count: lines ? lines.textContent.split('\\n').length : -1,
      codeLines: code ? code.textContent.split('\\n').length : -1,
      tail: lines ? lines.textContent.split('\\n').slice(-2) : [],
    };
  })()`);
  failures += report(
    '加了一行后行号也跟着加一个',
    grown.count === grown.codeLines && grown.count === expectedLines + 1,
    `行号 ${grown.count} / 源码 ${grown.codeLines} / 期望 ${expectedLines + 1}`
  );

  /**
   * 第二块图：超长行不能把下面的行号挤下去。
   *
   * 先确认这条用例真的成立——长行必须**超出**面板宽度，否则源码不会折行，
   * 「不折行」的实现与「折行」的实现看起来一模一样，断言过了也什么都没验证到。
   * （第一版的探针就踩过这种「测了个寂寞」：窗口够宽时两种实现结果相同。）
   */
  const blocks = await evaluate(`document.querySelectorAll('.mle-mermaid-wrap').length`);
  requireEnv(blocks >= 2, `文档里应有 2 块图，实际 ${blocks}`);

  const longBlock = await evaluate(`(() => {
    const wrap = document.querySelectorAll('.mle-mermaid-wrap')[1];
    wrap.querySelector('.mle-mermaid-preview').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    return true;
  })()`);
  requireEnv(longBlock === true, '双击第二块图失败');
  await new Promise(r => setTimeout(r, 400));

  const longCheck = await evaluate(`(() => {
    const wrap = document.querySelectorAll('.mle-mermaid-wrap')[1];
    const linesEl = wrap.querySelector('.mle-source-lines');
    const codeEl = wrap.querySelector('code');
    if (!linesEl || !codeEl) return { error: 'missing' };
    const numbers = linesEl.textContent.split('\\n');
    const text = codeEl.textContent;
    const starts = []; let at = 0;
    for (const line of text.split('\\n')) { starts.push(at); at += line.length + 1; }
    const linesNode = linesEl.firstChild, codeNode = codeEl.firstChild;
    if (!linesNode || !codeNode) return { error: 'no-text-node' };
    const rectOf = (tn, off) => {
      const r = document.createRange();
      r.setStart(tn, off);
      r.setEnd(tn, Math.min(off + 1, tn.textContent.length));
      return r.getBoundingClientRect().top;
    };
    const deltas = []; let lo = 0;
    for (let n = 0; n < numbers.length; n += 1) {
      deltas.push(Math.round(rectOf(linesNode, lo) - rectOf(codeNode, starts[n])));
      lo += numbers[n].length + 1;
    }
    return {
      deltas, lineCount: numbers.length,
      clientWidth: Math.round(codeEl.clientWidth),
      scrollWidth: Math.round(codeEl.scrollWidth),
      whiteSpace: getComputedStyle(codeEl).whiteSpace,
      overflowX: getComputedStyle(codeEl).overflowX,
    };
  })()`);
  requireEnv(!longCheck.error, `量不到第二块图：${longCheck.error}`);
  requireEnv(longCheck.lineCount === 4, `第二块源码应为 4 行，实际 ${longCheck.lineCount}`);
  // 对照量：确认这一行真的超出了面板——否则「不折行」根本没被检验到。
  requireEnv(
    longCheck.scrollWidth > longCheck.clientWidth,
    `长行没有超出面板（${longCheck.scrollWidth} vs ${longCheck.clientWidth}），这条用例不成立`
  );
  const longWorst = Math.max(...longCheck.deltas.map(Math.abs));
  console.log(`  长行块：白空格=${longCheck.whiteSpace} overflow-x=${longCheck.overflowX} 宽 ${longCheck.clientWidth}/${longCheck.scrollWidth} 偏差 ${JSON.stringify(longCheck.deltas)}`);
  failures += report(
    '超长行不折行（横向滚动），下面的行号不被挤下去',
    longCheck.whiteSpace === 'pre' && longWorst <= 1,
    `white-space=${longCheck.whiteSpace} 最大偏差 ${longWorst}px`
  );
});

finish(failures);