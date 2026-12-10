/**
 * 探针：渲染编辑区滚动时，有没有把视口行号报给宿主（`viewport.line`）。
 *
 * 为什么需要它：宿主 smoke 的桩里 `postMessage` 是被直接调用的，看不到
 * 「真滚一下会不会触发上报」——那要渲染层 + 真实布局 + rAF 一起才成立。这条链
 * 断掉时的表现正是用户报的「源码区一闪一闪不跟进、大纲不动」，而在桩里一切正常。
 *
 * 判据：
 *   1. `.mle-host` 真的是滚动容器（不是的话滚动事件根本不响，见 theme.css 的高度链路）；
 *   2. 打开 `viewport.watch` 后，顶部就报出**文件行**（含 front matter 偏移，不是 1）；
 *   3. 往下滚动，行号单调增大；
 *   4. 滚到底部，行号接近文档末尾。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const FRONT_MATTER = ['---', 'title: probe', '---', ''];
const lines = [...FRONT_MATTER];
for (let chapter = 1; chapter <= 6; chapter += 1) {
  lines.push(`# 第 ${chapter} 章`, '');
  for (let paragraph = 0; paragraph < 12; paragraph += 1) {
    lines.push(`第 ${chapter} 章的第 ${paragraph + 1} 段正文，用来把文档撑长，好让滚动真的发生。`, '');
  }
}
const content = lines.join('\n');
/** 1-based 文件行：前 4 行是 front matter 与它后面的空行。 */
const firstHeadingFileLine = FRONT_MATTER.length + 1;
const totalLines = lines.length;

const options = {
  blankLines: 'preserve',
  imageFolder: 'assets',
  mermaidTheme: 'redux-color',
  mermaidLook: 'neo',
  typoraShortcuts: true,
  fontFamily: '',
  fontSize: 0,
  lineHeight: 0,
  paragraphSpacing: 0,
  spellWords: [],
  spellFlag: [],
  minimalEditThreshold: 32768,
};

/**
 * 外壳照抄 `lib.webviewPage`，只多一个记录器：真机里 `postMessage` 发给宿主，
 * 这里把它收进 `window.__lines`，探针才看得到渲染层到底说了什么。
 */
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(path.join(DIST, 'webview.css')).href}">
<style>body{margin:0;overflow:hidden;width:100%;height:100%}</style></head><body>
<div id="live-editor"></div>
<script>
window.__lines = [];
window.acquireVsCodeApi = function () {
  let state;
  return {
    postMessage: function (message) {
      if (message && message.type === 'viewport.line') window.__lines.push(message.line);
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

await withBrowser({ html, width: 900, height: 500, label: 'viewport' }, async ({ evaluate, waitFor, close }) => {
  await waitFor(`!!document.querySelector('.mle-content h1')`, { what: '编辑器渲染出标题' });

  const scrollable = await evaluate(
    `(() => { const h = document.querySelector('.mle-host'); return h ? h.scrollHeight - h.clientHeight : -1; })()`
  );
  requireEnv(scrollable > 200, `.mle-host 不是滚动容器（可滚距离 ${scrollable}px），滚动事件不会响`);
  console.log(`  环境自检：可滚距离 ${scrollable}px，文档 ${totalLines} 行`);

  // 宿主在「有人在听」时才会打开上报（源码区打开 / 大纲可见）。
  await evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'viewport.watch', watch: true } }))`);
  await new Promise(resolve => setTimeout(resolve, 150));

  const linesSeen = () => evaluate(`window.__lines.slice()`);
  const top = await linesSeen();
  failures += report(
    '打开 viewport.watch 后立刻报出行号',
    top.length > 0,
    `收到 ${JSON.stringify(top)}`
  );
  failures += report(
    '顶部报的是文件行（含 front matter 偏移）',
    top.at(-1) === firstHeadingFileLine,
    `期望 ${firstHeadingFileLine}，实际 ${top.at(-1)}`
  );

  const sample = async ratio => {
    await evaluate(`(async () => {
      const host = document.querySelector('.mle-host');
      host.scrollTop = Math.round((host.scrollHeight - host.clientHeight) * ${ratio});
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return host.scrollTop;
    })()`);
    return evaluate(`window.__lines.at(-1) ?? null`);
  };

  const middle = await sample(0.5);
  const bottom = await sample(1);
  console.log(`  行号采样：顶部 ${top.at(-1)} → 中间 ${middle} → 底部 ${bottom}`);

  failures += report(
    '往下滚动，行号单调增大',
    typeof middle === 'number' && typeof bottom === 'number' && middle > top.at(-1) && bottom > middle,
    `顶部 ${top.at(-1)} → 中间 ${middle} → 底部 ${bottom}`
  );
  // Scrolled to the very bottom, the block at the TOP of the viewport is still a
  // screenful above the last line, so the bound is "well past the middle", not
  // "the last line".
  failures += report(
    '滚到底部，行号落在文档后半段',
    typeof bottom === 'number' && bottom > totalLines * 0.8 && bottom <= totalLines,
    `期望 ${Math.round(totalLines * 0.8)}~${totalLines}，实际 ${bottom}`
  );

  close();
});

finish(failures);
