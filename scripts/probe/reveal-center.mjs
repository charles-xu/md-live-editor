/**
 * 探针：在小节点「章节」后，标题是不是真的停在屏幕中间。
 *
 * 为什么需要它：这条链在桩里是一切的「对着的」——`scrollIntoView({block:'center'})`
 * 本身没错，错的是 tiptap 的 `focus()` 会在下一帧的 rAF 里再跑一次
 * `view.scrollIntoView()`（最近边缘对齐），把那一次居中覆盖掉。只有真浏览器 +
 * 真布局 + rAF 才看得到，jsdom 里 `scrollIntoView` 是空操作。
 *
 * 用户报的原话（2026-12-15）：「当点左边的大纲栏里的章节时，期望对应的章节标题
 * 位于屏幕中间」。修复前实测：点第 3 章后标题距宿主顶边 305px，而视口只有 346px
 * 高——标题贴在屏幕最上面。修复后三个位置（靠上 / 中间 / 靠下）偏离都 ≤ 1px。
 *
 * 判据：
 *   1. 靠上、中间、靠下三个章节的标题中线都落在视口中线 ±24px 内；
 *   2. 内容缩放 200% 时同样成立（rect 与 scrollTop 的坐标系必须一致）。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const lines = ['---', 'title: probe', '---', ''];
for (let chapter = 1; chapter <= 12; chapter += 1) {
  lines.push(`# 第 ${chapter} 章`, '');
  for (let paragraph = 0; paragraph < 10; paragraph += 1) {
    lines.push(`第 ${chapter} 章的第 ${paragraph + 1} 段正文，用来把文档撑长，好让滚动真的发生。`, '');
  }
}
const content = lines.join('\n');

const options = {
  blankLines: 'preserve',
  imageFolder: 'assets',
  mermaidTheme: 'redux-color',
  mermaidLook: 'neo',
  fontFamily: '',
  fontSize: 0,
  lineHeight: 0,
  paragraphSpacing: 0,
  spellWords: [],
  spellFlag: [],
  minimalEditThreshold: 32768,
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
            type: 'init',
            protocolVersion: message.protocolVersion,
            viewGeneration: message.viewGeneration,
            documentVersion: 1,
            resourceBase: '',
            loss: null,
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

await withBrowser({ html, width: 900, height: 500, label: 'reveal-center' }, async ({ evaluate, waitFor }) => {
  await waitFor(`!!document.querySelector('.mle-content h1')`, { what: '编辑器渲染出标题' });
  const headings = await evaluate(`[...document.querySelectorAll('.mle-content h1')].map(h => h.textContent)`);
  requireEnv(headings.length >= 10, `标题不足：${JSON.stringify(headings)}`);
  console.log(`  环境自检：${headings.length} 个一级标题`);

  /**
   * 发 `reveal.heading`，等平滑滚动停下来，返回标题中线与宿主可视区中线的差。
   *
   * 采样多个时刻而不是只测最终值：修复前「轨迹」里能直接看到 rAF 那次边缘对齐
   * 把 offset 拉回 153px（视口 346px 高的一半），比只看终点更容易看出是哪一步
   * 在抢滚动。
   */
  const clickChapter = async (index, settleMs = 900) => {
    await evaluate(`(() => { document.querySelector('.mle-host').scrollTop = 0; return 1; })()`);
    await new Promise(r => setTimeout(r, 80));
    await evaluate(`window.dispatchEvent(new MessageEvent('message', { data: {
      type: 'reveal.heading', text: ${JSON.stringify(index.text)}, level: 1, line: 0 } }))`);
    const trace = [];
    for (const wait of [100, 300, 900, 2500]) {
      await new Promise(r => setTimeout(r, wait === 100 ? 100 : wait - trace.at(-1).wait));
      trace.push({ wait, ...(await evaluate(`(() => {
        const host = document.querySelector('.mle-host');
        const target = [...document.querySelectorAll('.mle-content h1')][${index.i}];
        const hr = host.getBoundingClientRect();
        const tr = target.getBoundingClientRect();
        return { offset: (tr.top + tr.bottom) / 2 - (hr.top + hr.bottom) / 2, scrollTop: host.scrollTop };
      })()`)) });
    }
    console.log(`    轨迹 ${JSON.stringify(trace.map(t => [t.wait, Math.round(t.offset), Math.round(t.scrollTop)]))}`);
    await new Promise(r => setTimeout(r, Math.max(0, settleMs - 2500)));
    return evaluate(`(() => {
      const host = document.querySelector('.mle-host');
      const target = [...document.querySelectorAll('.mle-content h1')][${index.i}];
      const hr = host.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      return {
        offset: (tr.top + tr.bottom) / 2 - (hr.top + hr.bottom) / 2,
        headingTop: tr.top - hr.top,
        viewportHeight: hr.height,
        scrollTop: host.scrollTop,
      };
    })()`);
  };

  for (const [i, text] of [[2, '第 3 章'], [6, '第 7 章'], [10, '第 11 章']]) {
    const result = await clickChapter({ i, text });
    console.log(`  点「${text}」→ 标题中线偏离视口中线 ${result.offset.toFixed(1)}px `
      + `(距顶 ${result.headingTop.toFixed(1)}px / 视口 ${result.viewportHeight.toFixed(0)}px, scrollTop=${result.scrollTop.toFixed(0)})`);
    failures += report(`「${text}」居中`, Math.abs(result.offset) <= 24, `偏离 ${result.offset.toFixed(1)}px`);
  }

  // 缩放不是 100% 时，内容带 CSS zoom，rect 与 scrollTop 的坐标系是否仍然一致。
  // 保持一致是这条换算能成立的前提（与 typewriterScroll 同一个假设）。
  await evaluate(`(() => { const c = document.querySelector('.mle-content'); c.style.zoom = '2'; return 1; })()`);
  await new Promise(r => setTimeout(r, 200));
  const zoomed = await clickChapter({ i: 6, text: '第 7 章' });
  console.log(`  zoom=2 点「第 7 章」→ 偏离 ${zoomed.offset.toFixed(1)}px（scrollTop=${zoomed.scrollTop.toFixed(0)}）`);
  failures += report('zoom=2 时仍然居中', Math.abs(zoomed.offset) <= 24, `偏离 ${zoomed.offset.toFixed(1)}px`);
});

finish(failures);