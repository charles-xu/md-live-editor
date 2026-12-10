/**
 * 探针：Mermaid 的单击 / 双击两种手势。
 *
 *   node scripts/probe/mermaid-gestures.mjs
 *
 * 用真实产物 + 真实 CDP 输入（不是合成事件——`window` 上的监听收不到合成事件，
 * 这一点踩过）。判据：
 *   1. 单击 → 打开放大查看层；
 *   2. 双击 → 进入源码编辑态，且**不**打开查看层（两者不能互相抢）；
 *   3. 双击后查看层没被误开。
 */
import { finish, report, requireEnv, withBrowser } from './lib.mjs';

const content = '# 标题\n\n前置段落。\n\n```mermaid\nflowchart LR\n  A[开始] --> B[结束]\n```\n\n后置段落。\n';

let failures = 0;

await withBrowser({ content, label: 'gestures' }, async ({ send, evaluate, waitFor, close }) => {
  await waitFor(`!!document.querySelector('.mle-mermaid-preview svg')`, { what: 'mermaid 渲染出 SVG' });

  const rect = JSON.parse(await evaluate(`(() => {
    const el = document.querySelector('.mle-mermaid-preview');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`));
  requireEnv(Number.isFinite(rect.x) && Number.isFinite(rect.y), '拿不到图的屏幕坐标');

  const click = async (x, y, clickCount) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
  };

  // --- 双击：必须先测，因为单击会打开全屏遮罩 ---
  await click(rect.x, rect.y, 1);
  await click(rect.x, rect.y, 2);
  await new Promise(r => setTimeout(r, 700));

  const afterDouble = JSON.parse(await evaluate(`JSON.stringify({
    editing: !!document.querySelector('.mle-mermaid-wrap.is-editing'),
    viewer: !!document.querySelector('.mle-diagram-viewer'),
  })`));
  failures += report('双击进入源码编辑', afterDouble.editing === true);
  failures += report('双击不打开放大层', afterDouble.viewer === false);

  // 退出编辑态，回到干净状态
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await evaluate(`document.querySelector('.mle-diagram-viewer')?.remove()`);
  await new Promise(r => setTimeout(r, 400));

  // --- 单击：应打开查看层 ---
  await click(rect.x, rect.y, 1);
  await new Promise(r => setTimeout(r, 700));
  const afterSingle = await evaluate(`!!document.querySelector('.mle-diagram-viewer')`);
  failures += report('单击打开放大层', afterSingle === true);

  close();
});

finish(failures);