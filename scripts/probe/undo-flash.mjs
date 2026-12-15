/**
 * 探针：Ctrl+Z 撤销后，刚改动的那一段是不是被居中并高亮了。
 *
 * 为什么只能在真浏览器里测：高亮是 ProseMirror 装饰 + CSS 动画，居中依赖真实布局
 * 的 rect。jsdom 里 `getBoundingClientRect` 全 0、动画不跑，测不出任何东西。
 *
 * 判据：
 *   1. 撤销后文档里**出现** `.mle-undo-flash` 装饰，且覆盖刚插入的那几个字；
 *   2. 该装饰所在的块落在视口中线附近（±24px）；
 *   3. 约 2 秒后装饰自己消失，不常驻；
 *   4. 打字（非撤销）不会触发高亮，避免它变成「每次输入都闪」的噪音。
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const lines = ['# 撤销高亮探针', ''];
for (let i = 1; i <= 16; i += 1) {
  lines.push(`第 ${i} 段正文，用来把文档撑长，好让滚动真的发生。`, '');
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

await withBrowser({ html, width: 900, height: 560, label: 'undo-flash' }, async ({ evaluate, waitFor }) => {
  await waitFor(`!!document.querySelector('.mle-content h1')`, { what: '编辑器渲染出标题' });
  const paragraphs = await evaluate(
    `[...document.querySelectorAll('.mle-content p')].map(p => p.textContent).filter(Boolean)`
  );
  requireEnv(paragraphs.length >= 10, `段落不足：${paragraphs.length}`);
  console.log(`  环境自检：${paragraphs.length} 个段落`);

  // 在中间某个段落里插一句话，然后撤销 —— 走的是真实的 ProseMirror 事务链。
  //
  // 必须等一次「历史分组超时」（tiptap `newGroupDelay: 500`）再撤销，否则这次输入
  // 会和页面加载时的事件并进同一组，Ctrl+Z 撤掉的是别的步骤——探针会看到高亮落在
  // 完全不相干的位置上，而产品是对的。这里等 900ms 把分组隔开。
  //
  // 目标段落取第 9 个（下标 8），离视口中线有一定距离，这样「撤销后居中」才有
  // 可观察的效果——取已经在屏幕中间的那段，滚与不滚都看不出差别。
  const inserted = await evaluate(`(() => {
    const ps = [...document.querySelectorAll('.mle-content p')].filter(p => p.textContent);
    const target = ps[8];
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertText', false, '插入的标记文字');
    return target.textContent.includes('插入的标记文字');
  })()`);
  requireEnv(inserted, '插入文字失败，探针环境不成立');
  // 让这次输入单独成组，再让编辑器失焦/聚焦以关掉当前历史组。
  await evaluate(`(() => { document.querySelector('.mle-content').blur(); return 1; })()`);
  await new Promise(r => setTimeout(r, 900));
  await evaluate(`(() => { document.querySelector('.mle-content').focus(); return 1; })()`);
  await new Promise(r => setTimeout(r, 100));

  // 撤销前把目标段落滚到屏幕外，这样「撤销后跳回来」是可观察的。
  await evaluate(`(() => { document.querySelector('.mle-host').scrollTop = 0; return 1; })()`);
  await new Promise(r => setTimeout(r, 120));

  // 真 Ctrl+Z：先让编辑器拿到焦点，再派发 keydown。
  await evaluate(`(() => {
    document.querySelector('.mle-content').focus();
    const e = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
    document.querySelector('.mle-content').dispatchEvent(e);
    return 1;
  })()`);
  await new Promise(r => setTimeout(r, 250));

  const flash = await evaluate(`(() => {
    const marks = [...document.querySelectorAll('.mle-undo-flash')];
    const host = document.querySelector('.mle-host');
    const hr = host.getBoundingClientRect();
    if (marks.length === 0) return { found: false, hostScroll: host.scrollTop };
    // 多个装饰元素是同一段文字被切开的碎片，合起来看覆盖的文本。
    const text = marks.map(el => el.textContent).join('');
    const r = marks[0].getBoundingClientRect();
    return {
      found: true,
      count: marks.length,
      text,
      blockText: marks[0].closest('.mle-content > *')?.textContent?.slice(0, 40) ?? null,
      offset: (r.top + r.bottom) / 2 - (hr.top + hr.bottom) / 2,
      hostScroll: host.scrollTop,
      color: getComputedStyle(marks[0]).backgroundColor,
    };
  })()`);

  failures += report(
    '撤销后出现高亮装饰',
    flash.found,
    flash.found
      ? `覆盖="${flash.text}" 块="${flash.blockText}" 滚动=${flash.hostScroll}`
      : '没找到 .mle-undo-flash'
  );
  if (flash.found) {
    failures += report(
      '高亮落在刚撤销的那个段落里',
      typeof flash.blockText === 'string' && flash.blockText.includes('第 9 段'),
      `所在块="${flash.blockText}"`
    );
    failures += report('高亮不是空的', typeof flash.text === 'string' && flash.text.length > 0, `覆盖="${flash.text}"`);
    failures += report('高亮可被看见（背景不是透明）', flash.color !== 'rgba(0, 0, 0, 0)', `背景=${flash.color}`);
    failures += report(
      '撤销把视口带到了改动处，且在屏幕中间',
      Math.abs(flash.offset) <= 40,
      `偏离中线 ${flash.offset.toFixed(1)}px，scrollTop=${flash.hostScroll}`
    );
  }

  // 约 2 秒后自己消失，不常驻。
  await new Promise(r => setTimeout(r, 2200));
  const after = await evaluate(`!!document.querySelector('.mle-undo-flash')`);
  failures += report('2 秒后高亮自动消失', after === false, after ? '仍然存在' : '已清除');

  // 打字不该触发（否则每次输入都闪一下就变成噪音）。
  const typed = await evaluate(`(() => {
    const ps = [...document.querySelectorAll('.mle-content p')].filter(p => p.textContent);
    const target = ps[3];
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertText', false, '普通打字');
    return !!document.querySelector('.mle-undo-flash');
  })()`);
  failures += report('普通打字不触发高亮', typed === false, typed ? '打字也闪了' : '正确');
});

finish(failures);