/**
 * 探针：查找 / 替换面板在真实 webview 里的行为，以及源码面板的按键。
 *
 *   node scripts/probe/search-panel.mjs
 *
 * 为什么需要真机：Ctrl+F / Ctrl+H 能不能**到达**渲染层是浏览器与 VS Code 的行为，
 * jsdom 与桩件都答不了；而「Tab 在源码面板里会跳到「完成」按钮」这条同样只有真
 * layout 才现形（实测过：`activeElement` 变成 `mle-source-done`，源码一个字没改）。
 *
 * 判据：
 *   1. Ctrl+F 打开面板并聚焦查找框；
 *   2. 输入查询后计数与高亮都出来，且视口跳到第一个命中；
 *   3. Ctrl+H 展开替换行并聚焦替换框；
 *   4. 「下一个」/ Enter 推进命中；
 *   5. Esc 关掉面板、焦点回编辑器；
 *   6. mermaid 源码面板里 Tab 插入缩进而**不**离开面板；
 *   7. 公式 textarea 里 Tab 同样插入缩进；
 *   7b. 回车新起一行后 Tab 缩进那一行（空行上的 Tab 曾经什么都不做）；
 *   8. 渲染失败时**不**把光标搬到源码末尾（「打一个字就跳到结尾」那个 bug）；
 *   9. `\t` 缩进被 mermaid 接受（与空格等价）—— 一次浏览器跑完所有用例，
 *      见下面 `TAB_CASES` 的注释：每例一个浏览器会给出互相矛盾的结果。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const format = [
  '# 标题', '',
  // 第一处「苹果」刻意放在文档**靠下**的位置：如果它就在开头，滚动会被容器
  // 夹在 0，于是「居中」与「不滚」两种实现结果一样，断言就测不出东西。
  ...Array.from({ length: 12 }, (_, i) => `开头的填充段落 ${i + 1}。`, ''),
  '苹果 香蕉 苹果。', '',
  '```mermaid', 'flowchart LR', '  A[开始] --> B[结束]', '```', '',
  '$$', 'a = b', '$$', '',
  // 这段填充是为了让文档明显长过一屏：「居中」只有在还有地方可滚时才有意义。
  // 之前这篇只有十几个块、一屏装得下，于是「居中」与「不滚动」在结果上一样，
  // 断言能过，但什么都没验证到。900px 高的窗口里要撑到 3 屏以上才够。
  ...Array.from({ length: 45 }, (_, i) => `填充段落 ${i + 1}，用来把文档撑到一屏以上。`, ''),
  '再来一个苹果。', '',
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
    postMessage: function (m) {
      if (m && m.type === 'ready') setTimeout(function () {
        window.dispatchEvent(new MessageEvent('message', { data: {
          type: 'init', protocolVersion: m.protocolVersion, viewGeneration: m.viewGeneration,
          documentVersion: 1, resourceBase: '', loss: null, options: ${JSON.stringify(options)},
          content: ${JSON.stringify(format)} } }));
      }, 40);
    },
    getState: function () { return state; }, setState: function (v) { state = v; },
  };
};
</script>
<script type="module" src="${pathToFileURL(path.join(DIST, 'webview.js')).href}"></script>
</body></html>`;

/** 面板 / 源码区的当前状态，一次取值够所有断言用。 */
const STATE = `(() => {
  const s = window.getSelection();
  const code = document.querySelector('.mle-mermaid-source code');
  const mathInput = document.querySelector('.mle-math-input');
  const active = document.activeElement;
  const findPanel = document.querySelector('.mle-find');
  const findInput = findPanel && findPanel.querySelector('.mle-find-row .mle-find-input');
  const replaceRow = findPanel && findPanel.querySelector('.mle-find-replace');
  return JSON.stringify({
    findOpen: !!findPanel,
    findValue: findInput ? findInput.value : null,
    findFocused: !!(findInput && active === findInput),
    count: findPanel ? (findPanel.querySelector('.mle-find-count')?.textContent ?? '') : null,
    replaceVisible: !!(replaceRow && replaceRow.classList.contains('is-visible')),
    replaceFocused: !!(replaceRow && active === replaceRow.querySelector('.mle-find-input')),
    mermaidText: code ? code.textContent : null,
    mermaidCaret: s.anchorNode && code && code.contains(s.anchorNode) ? s.anchorOffset : null,
    mermaidEditing: !!document.querySelector('.mle-mermaid-wrap.is-editing'),
    mermaidError: document.querySelector('.mle-mermaid-preview.is-error') ? true : false,
    mathText: mathInput ? mathInput.value : null,
    mathFocused: !!(mathInput && active === mathInput),
    focus: active ? (active.className || active.tagName) : null,
    // 两个输入框的 className 完全相同，光看 focus 的字符串分不出是哪一个；
    // 这一条把「到底是哪个字段拿到焦点」写清楚，失败时不必再猜。
    focusField: (() => {
      if (!findPanel || !active) return null;
      const row = active.closest && active.closest('.mle-find-row');
      if (!row) return null;
      return row.classList.contains('mle-find-replace') ? 'replace' : 'find';
    })(),
    hitCount: document.querySelectorAll('.mle-find-hit').length,
    currentHit: document.querySelectorAll('.mle-find-hit.is-current').length,
  });
})()`;

let failures = 0;

/**
 * 同一段源码在不同缩进下的接受程度。
 *
 * **一次浏览器跑完全部用例**是刻意的：第一版每个用例起一个浏览器，冷启动与
 * mermaid chunk 的拉取让 8 秒的窗口不够，两次运行给出了相反的结论 —— 那是启动
 * 竞态，不是数据。放进一篇文档里逐块渲染就稳定了。
 *
 * 重点在最后两条：**制表符也必须被接受**。产品现在插的是空格，但用户的旧文档里
 * 可能已经存着制表符缩进 —— 那种文件打开后必须照样渲染得出来，否则「换个缩进
 * 风格」就变成了「我的图全坏了」。
 */
const TAB_CASES = [
  ['两空格缩进（产品现在的口径）', 'flowchart LR\n  A[开始] --> B[结束]'],
  ['四空格缩进', 'flowchart LR\n    A[开始] --> B[结束]'],
  ['标签内部带空格', 'flowchart LR\nA[  开始  ] --> B'],
  ['箭头两侧各两个空格', 'flowchart LR\nA  -->  B'],
  ['制表符缩进（旧文档，必须照样渲染）', 'flowchart LR\n\tA[开始] --> B[结束]'],
];

await withBrowser({ html, width: 1100, height: 900, label: 'search-panel' }, async ({ send, evaluate, waitFor, close }) => {
  await waitFor(`!!document.querySelector('.mle-mermaid-preview svg')`, { what: 'mermaid 渲染出 SVG' });
  await waitFor(`!!document.querySelector('.mle-content h1')`, { what: '正文挂载' });

  // CDP 的修饰键位掩码：1=Alt 2=Ctrl 4=Meta 8=Shift。`Input.dispatchKeyEvent`
  // 不认 `{ shift: true }` 这种形状 —— 上一版那么写，Shift+Tab 实际发出去的是
  // 裸 Tab（于是又缩进了两格，看起来像「反缩进坏了」）。
  const SHIFT = 8;
  const chord = async (key, code, vk, modifiers = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
  };
  const plain = async (key, code, vk, text, modifiers = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text, unmodifiedText: text, modifiers });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
  };
  const typeText = async text => {
    for (const ch of text) {
      const upper = ch.toUpperCase();
      await plain(ch, `Key${upper}`, upper.charCodeAt(0), ch);
    }
  };
  const click = async (x, y, n) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: n });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: n });
  };

  // ---------- 1. Ctrl+F 打开面板 ----------
  // 先把焦点放进正文：面板是"编辑器里"的功能，键得打在编辑器上。
  await evaluate(`document.querySelector('.mle-content').focus()`);
  await new Promise(r => setTimeout(r, 120));
  await chord('f', 'KeyF', 70, 2); // 2 = Ctrl
  await new Promise(r => setTimeout(r, 250));
  const opened = JSON.parse(await evaluate(STATE));
  failures += report('Ctrl+F 打开查找面板', opened.findOpen === true, JSON.stringify(opened));
  failures += report('打开后焦点在查找框里', opened.findFocused === true, `focus=${opened.focus}`);

  // ---------- 2. 输入查询：计数、高亮、跳到第一个命中 ----------
  await typeText('苹果');
  await new Promise(r => setTimeout(r, 350));
  const searched = JSON.parse(await evaluate(STATE));
  failures += report('计数显示 1/3（三处命中）', searched.count === '1/3', `count=${searched.count}`);
  failures += report('三处命中都画了高亮，且当前那处另有一种样式',
    searched.hitCount === 3 && searched.currentHit === 1,
    `hitCount=${searched.hitCount} current=${searched.currentHit}`);

  const scrolledToFirst = await evaluate(`(() => {
    // 第一个命中在正文第一段；它应当停在滚动容器的**正中**，而不是仅仅「在视野内」。
    // 用户 2026-12-15 报的「有时候屏幕中找不到」，正是旧逻辑「只在距边缘 40px 以内
    // 才滚」造成的：命中可以停在屏幕外的同时被判定为「已经可见」。
    const hits = [...document.querySelectorAll('.mle-find-hit')];
    if (!hits.length) return 'no-hit';
    const host = document.querySelector('.mle-host').getBoundingClientRect();
    const rect = hits[0].getBoundingClientRect();
    const inside = rect.top >= host.top - 2 && rect.bottom <= host.bottom + 2;
    const offset = (rect.top + rect.bottom) / 2 - (host.top + host.bottom) / 2;
    const hostEl = document.querySelector('.mle-host');
    return JSON.stringify({
      inside, offset: Math.round(offset),
      scrollTop: hostEl.scrollTop, scrollHeight: hostEl.scrollHeight, clientHeight: hostEl.clientHeight,
      hitTop: Math.round(rect.top - host.top), hitH: Math.round(rect.height),
    });
  })()`);
  const firstHit = JSON.parse(scrolledToFirst);
  failures += report('打完查询就把第一个命中滚进视野', firstHit.inside === true, scrolledToFirst);
  failures += report(
    '第一个命中停在屏幕中间',
    Math.abs(firstHit.offset) <= 24,
    `偏离中线 ${firstHit.offset}px`
  );

  // ---------- 3. Enter / Shift+Enter 走命中 ----------
  await plain('Enter', 'Enter', 13, '\r');
  await new Promise(r => setTimeout(r, 250));
  const second = JSON.parse(await evaluate(STATE));
  failures += report('Enter 走到 2/3', second.count === '2/3', `count=${second.count}`);
  // 向前推进到下一个命中时，也应当居中——否则用户按 Enter 后仍然要自己找。
  const secondCentered = await evaluate(`(() => {
    const current = document.querySelector('.mle-find-hit.is-current');
    if (!current) return 'no-current';
    const host = document.querySelector('.mle-host').getBoundingClientRect();
    const rect = current.getBoundingClientRect();
    const inside = rect.top >= host.top - 2 && rect.bottom <= host.bottom + 2;
    const offset = (rect.top + rect.bottom) / 2 - (host.top + host.bottom) / 2;
    return JSON.stringify({ inside, offset: Math.round(offset) });
  })()`);
  const secondHit = JSON.parse(secondCentered);
  failures += report('Enter 之后的命中也在视野内', secondHit.inside === true, secondCentered);
  failures += report(
    'Enter 之后的命中同样居中',
    Math.abs(secondHit.offset) <= 24,
    `偏离中线 ${secondHit.offset}px`
  );

  await chord('f', 'KeyF', 70, 2);
  await new Promise(r => setTimeout(r, 200));
  const refocused = JSON.parse(await evaluate(STATE));
  failures += report('再按 Ctrl+F 位置不重置（还是 2/3）', refocused.count === '2/3', `count=${refocused.count}`);

  // ---------- 4. Ctrl+H 展开替换行 ----------
  await chord('h', 'KeyH', 72, 2);
  await new Promise(r => setTimeout(r, 250));
  const withReplace = JSON.parse(await evaluate(STATE));
  failures += report('Ctrl+H 展开替换行', withReplace.replaceVisible === true);
  failures += report('Ctrl+H 把焦点放进替换框', withReplace.replaceFocused === true, `focus=${withReplace.focus} field=${withReplace.focusField}`);

  // ---------- 5. 替换：真的改到文档，而且一次撤销能退回 ----------
  // 这是整条链路唯一会把**文档改掉**的路径（索引 → 文档位置 → 事务），所以值得
  // 单独验：映射错一格就会改到旁边的字，而且不会有任何报错。

  // 在替换框里打字不该把文档滚走：正在改写的就是眼下这一处。
  await evaluate(`(() => {
    const field = document.querySelector('.mle-find-replace .mle-find-input');
    field.focus(); field.value = '';
  })()`);
  await typeText('梨');
  await new Promise(r => setTimeout(r, 250));
  const whileTyping = JSON.parse(await evaluate(STATE));
  failures += report('在替换框里打字不会把文档滚走（命中与计数不变）',
    whileTyping.count === '2/3' && whileTyping.findValue === '苹果',
    `count=${whileTyping.count} find=${JSON.stringify(whileTyping.findValue)}`);

  const beforeReplace = await evaluate(`document.querySelector('.mle-content').textContent`);
  await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('.mle-find-action')];
    buttons.find(b => b.textContent === '全部替换').click();
  })()`);
  await new Promise(r => setTimeout(r, 400));
  const afterReplace = await evaluate(`document.querySelector('.mle-content').textContent`);
  const replaced = JSON.parse(await evaluate(STATE));
  // 只报「苹果 / 梨 各出现几次」，不把整篇 textContent 打出来：里面有 mermaid 的
  // 内联 CSS，一打印就是几十 KB，失败信息会被淹掉（实测过）。
  const tally = text => ({ 苹果: (text.match(/苹果/g) ?? []).length, 梨: (text.match(/梨/g) ?? []).length });
  failures += report('全部替换把文档里的每一处都改掉',
    tally(afterReplace).苹果 === 0 && tally(afterReplace).梨 === 3,
    `${JSON.stringify(tally(beforeReplace))} → ${JSON.stringify(tally(afterReplace))}`);
  failures += report('替换之后计数归零', replaced.count === '无结果', `count=${replaced.count}`);

  // Ctrl+Z：一次撤销必须把**所有**替换退回去（一次事务，不是 N 次）。
  // 光标得先放进正文 —— Ctrl+Z 归 ProseMirror 的历史管，而历史只认编辑器里的按键。
  await evaluate(`document.querySelector('.mle-content').focus()`);
  await chord('z', 'KeyZ', 90, 2);
  await new Promise(r => setTimeout(r, 400));
  const afterUndo = await evaluate(`document.querySelector('.mle-content').textContent`);
  failures += report('一次 Ctrl+Z 退掉全部替换（说明是一次事务）',
    tally(afterUndo).苹果 === 3,
    `${JSON.stringify(tally(afterUndo))}`);

  // ---------- 6. Esc 关掉，焦点回编辑器 ----------
  // 先把焦点交回查找框：上一步为了按 Ctrl+Z 把焦点放进了正文，而「Esc 关面板」
  // 是**面板持有键盘时**的行为（与这个仓库里其他浮层一致）。焦点已经在编辑器里
  // 时 Esc 有它自己的意思（收起源码面板），这里不替用户做决定。
  await evaluate(`document.querySelector('.mle-find-row .mle-find-input').focus()`);
  await new Promise(r => setTimeout(r, 120));
  await plain('Escape', 'Escape', 27);
  await new Promise(r => setTimeout(r, 250));
  const afterEsc = JSON.parse(await evaluate(STATE));
  failures += report('Esc 关掉面板', afterEsc.findOpen === false);
  failures += report('关掉后焦点回编辑器', String(afterEsc.focus).includes('mle-content'), `focus=${afterEsc.focus}`);
  failures += report('关掉后高亮也清掉（不留装饰在文档上）', afterEsc.hitCount === 0, `hitCount=${afterEsc.hitCount}`);

  // ---------- 7. mermaid 源码面板：Tab 插入缩进、不离开面板 ----------
  const graphBox = JSON.parse(await evaluate(`(() => {
    const el = document.querySelector('.mle-mermaid-preview');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  requireEnv(Number.isFinite(graphBox.x), '拿不到图的坐标');
  await click(graphBox.x, graphBox.y, 1);
  await click(graphBox.x, graphBox.y, 2);
  await new Promise(r => setTimeout(r, 500));

  const caretAt = offset => evaluate(`(() => {
    const code = document.querySelector('.mle-mermaid-source code');
    const r = document.createRange();
    r.setStart(code.firstChild, ${offset});
    r.collapse(true);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  })()`);

  // 光标放在第 2 行中间（`A` 之前），Tab 之后整行该多一个缩进宽度、焦点仍在这里。
  // 缩进是**空格**（用户要求：mermaid 源码用空格缩进，免得手打多个空格）；宽度取自
  // 这张图**别的**行 —— 这段源码只有第二行有缩进，而光标就在那一行，于是没有证据、
  // 用默认 2，Tab 之后是 4 格。
  const secondLineStart = 'flowchart LR\n'.length;
  await caretAt(secondLineStart + 2);
  await new Promise(r => setTimeout(r, 150));
  await plain('Tab', 'Tab', 9, undefined);
  await new Promise(r => setTimeout(r, 300));
  const tabbed = JSON.parse(await evaluate(STATE));
  const indent = tabbed.mermaidText === null ? null : /(?:^|\n)( +)/.exec(tabbed.mermaidText)?.[1] ?? null;
  failures += report('Tab 在 mermaid 源码里插入两个空格（不是制表符）',
    indent === '    ' && !tabbed.mermaidText.includes('\t'),
    `缩进=${JSON.stringify(indent)} text=${JSON.stringify(tabbed.mermaidText)}`);
  failures += report('Tab 之后焦点仍在编辑器里（没被「完成」按钮抢走）',
    String(tabbed.focus).includes('mle-content'),
    `focus=${tabbed.focus}`);

  // Shift+Tab 必须把刚加的两个空格去掉 —— 一次往返回到原处，否则「缩进单位」在
  // 两处各说各话（这正是这个探针要防的分叉）。
  await plain('Tab', 'Tab', 9, undefined, SHIFT);
  await new Promise(r => setTimeout(r, 300));
  const outdented = JSON.parse(await evaluate(STATE));
  failures += report('Shift+Tab 把缩进还回去（Tab 往返无损）',
    outdented.mermaidText === 'flowchart LR\n  A[开始] --> B[结束]',
    `text=${JSON.stringify(outdented.mermaidText)}`);

  // ---------- 7b. 回车继承上一行的缩进；空行上的 Tab 仍然有效 ----------
  // 两件用户报过的事挤在同一个键上：① 回车新起的那一行曾经不带缩进，写图得每行
  // 都补 Tab；② 那一行是空行，而 indentLines 曾经跳过空行，于是 Tab 被吃掉却
  // 什么都不发生。判据：回车后的新行已经有两格，再按 Tab 是四格。
  const beforeNewline = JSON.parse(await evaluate(STATE));
  await caretAt(beforeNewline.mermaidText.length);
  await new Promise(r => setTimeout(r, 150));
  await plain('Enter', 'Enter', 13, '\r');
  await new Promise(r => setTimeout(r, 400));
  const afterNewline = JSON.parse(await evaluate(STATE));
  failures += report('回车新起一行继承上一行的缩进',
    afterNewline.mermaidText === `${beforeNewline.mermaidText}\n  `,
    `回车后=${JSON.stringify(afterNewline.mermaidText)}`);
  await plain('Tab', 'Tab', 9, undefined);
  await new Promise(r => setTimeout(r, 300));
  const indentedNewLine = JSON.parse(await evaluate(STATE));
  failures += report('新行上再按 Tab 在继承的缩进之上再加一层',
    indentedNewLine.mermaidText === `${afterNewline.mermaidText}  `,
    `Tab 后=${JSON.stringify(indentedNewLine.mermaidText)}`);

  // ---------- 8. 源码区里的 Enter：插入换行，**不**把文本块切开 ----------
  // 这是「编辑框里的编辑功能有问题」的另一半。判据看两件事：源码里多了一个换行，
  // 而且文档里仍然只有**一个** mermaid 节点（块被切开的话会变成两个，第二个掉到
  // 围栏外面）。
  const beforeEnter = JSON.parse(await evaluate(STATE));
  const nodeCountBefore = await evaluate(`document.querySelectorAll('.mle-mermaid-wrap').length`);
  await caretAt(secondLineStart + 2);
  await new Promise(r => setTimeout(r, 120));
  await plain('Enter', 'Enter', 13, '\r');
  await new Promise(r => setTimeout(r, 500));
  const entered = JSON.parse(await evaluate(STATE));
  const nodeCountAfter = await evaluate(`document.querySelectorAll('.mle-mermaid-wrap').length`);
  failures += report('Enter 在源码里插入换行',
    entered.mermaidText !== beforeEnter.mermaidText &&
      (entered.mermaidText ?? '').split('\n').length === (beforeEnter.mermaidText ?? '').split('\n').length + 1,
    `前=${JSON.stringify(beforeEnter.mermaidText)} 后=${JSON.stringify(entered.mermaidText)}`);
  failures += report('Enter 没有把 mermaid 节点切成两块',
    nodeCountAfter === nodeCountBefore,
    `${nodeCountBefore} → ${nodeCountAfter}`);

  // ---------- 9. 渲染失败不搬光标（「打一个字就跳到结尾」） ----------
  // 把光标放到源码中间，敲一个让图非法的字符：光标必须留在原处。
  await caretAt(secondLineStart + 2);
  await new Promise(r => setTimeout(r, 120));
  await plain('>', 'Period', 190, '>');
  await new Promise(r => setTimeout(r, 900));
  const broken = JSON.parse(await evaluate(STATE));
  const end = broken.mermaidText ? broken.mermaidText.length : -1;
  failures += report('图渲染失败时图确实报错了（自检）', broken.mermaidError === true, JSON.stringify(broken.mermaidText));
  failures += report('渲染失败时光标留在原处，没有被搬到源码末尾',
    broken.mermaidCaret !== end,
    `caret=${broken.mermaidCaret} 末尾=${end}`);

  // ---------- 10. 公式 textarea：Tab 插入缩进 ----------
  const mathBox = JSON.parse(await evaluate(`(() => {
    const el = document.querySelector('[data-type="block-math"]');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  requireEnv(Number.isFinite(mathBox.x), '拿不到公式的坐标');
  await click(mathBox.x, mathBox.y, 1);
  await click(mathBox.x, mathBox.y, 2);
  await new Promise(r => setTimeout(r, 400));
  await evaluate(`(() => { const i = document.querySelector('.mle-math-input'); i.focus(); i.setSelectionRange(0, 0); })()`);
  await plain('Tab', 'Tab', 9, undefined);
  await new Promise(r => setTimeout(r, 300));
  const mathTabbed = JSON.parse(await evaluate(STATE));
  failures += report('Tab 在公式输入框里插入两个空格',
    mathTabbed.mathText !== null && mathTabbed.mathText.startsWith('  '),
    `text=${JSON.stringify(mathTabbed.mathText)}`);
  failures += report('Tab 之后焦点留在公式输入框里',
    mathTabbed.mathFocused === true,
    `focus=${mathTabbed.focus}`);

  close();
});

// ---------- 11. mermaid 接受空格缩进（一次浏览器跑完全部用例） ----------
const tabContent = TAB_CASES
  .map(([label, source]) => `## ${label}\n\n\`\`\`mermaid\n${source}\n\`\`\`\n`)
  .join('\n');

await withBrowser({ content: tabContent, width: 900, height: 1000, label: 'tab-accept' }, async ({ evaluate, waitFor, close }) => {
  // 先确认编辑器挂上了再取值：第二个浏览器是**冷启动**（新的 user-data-dir），
  // 直接 evaluate 时入口模块可能还没执行完，那一次取值会拿到 undefined ——
  // 实测过一次，表现成 JSON.parse 抛错，看起来像产品坏了。
  await waitFor(`!!document.querySelector('.mle-content')`, { what: '编辑器挂载' });
  const rows = JSON.parse(await evaluate(`(async () => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const wraps = document.querySelectorAll('.mle-mermaid-wrap');
      if (wraps.length < ${TAB_CASES.length}) { await new Promise(r => setTimeout(r, 250)); continue; }
      if ([...wraps].every(w => w.querySelector('svg') || w.querySelector('.is-error'))) break;
      await new Promise(r => setTimeout(r, 250));
    }
    return JSON.stringify([...document.querySelectorAll('.mle-mermaid-wrap')].map(w => ({
      svg: !!w.querySelector('svg'),
      err: (w.querySelector('.mle-mermaid-preview.is-error')?.textContent || '').replace(/\\s+/g, ' ').slice(0, 60),
    })));
  })()`));

  // 自检：基线（两空格缩进）必须渲染出来，否则后面的"接受"没有任何比较意义。
  requireEnv(rows[0]?.svg === true, '基线（两空格缩进）都没渲染出来，这个测量不成立');
  rows.forEach((row, index) => {
    const [label] = TAB_CASES[index] ?? ['?', ''];
    failures += report(`mermaid 接受：${label}`, row.svg === true, row.svg ? 'SVG' : `错误: ${row.err || '(无)'}`);
  });
  close();
});

finish(failures);
