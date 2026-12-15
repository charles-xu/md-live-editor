/**
 * Probing whether pandoc is installed.
 *
 * Its own module, with no `vscode` import, for two reasons:
 *   1. `node --test` can pin the caching behaviour without stubbing the host.
 *   2. It is the one place in the export path that talks to the outside world
 *      before anything else runs, so it deserves to be readable on its own.
 */

/**
 * ── 为什么是异步 + 缓存，而不是原来的 `spawnSync` ──
 *
 * `spawnSync` 卡的是**扩展宿主的主线程**：实测单次 71~160ms（Windows 上还要
 * 加上杀进程的扫描）。而一次「点导出」会连问两次——`exportBlocker()` 里问一次，
 * 对话框的提交分支又问一次——用户感受到的就是按下按钮后界面先僵一下。
 *
 * 两次之间有缓存：进程在扩展生命周期内不会凭空消失，问一次就够了。
 * 只缓存**成功**结果：没装 pandoc 的用户装完回来，下一次点击必须能看见变化。
 *
 * 失败时也 resolve `false`（`error` 事件）而不是 reject：调用方要的是「能不能
 * 用」这个布尔，不是一个需要 try/catch 的异常。
 */
let pandocProbe: Promise<boolean> | null = null;

export function pandocAvailable(): Promise<boolean> {
  if (!pandocProbe) {
    pandocProbe = new Promise<boolean>(resolve => {
      let settled = false;
      const done = (value: boolean): void => {
        if (settled) return;
        settled = true;
        // 失败不缓存：装完 pandoc 再点一次应该立刻好用。
        if (!value) pandocProbe = null;
        resolve(value);
      };
      try {
        // 用子进程读退出码：pandoc 在不在 PATH 里、能不能跑起来，只有跑一遍才算数。
        // `stdio: 'ignore'` 省掉管道，探测不需要输出。
        const child = spawnImpl('pandoc', ['--version'], { windowsHide: true, stdio: 'ignore' });
        child.on('error', () => done(false));
        child.on('close', code => done(code === 0));
      } catch {
        done(false);
      }
    });
  }
  return pandocProbe;
}

/** 测试用：清掉缓存，让下一个用例从干净状态开始。 */
export function resetPandocCache(): void {
  pandocProbe = null;
}

/**
 * The spawn used here, injected through a module-level binding so the test can
 * count invocations without spawning a real pandoc. Kept as a `let` rather than
 * a parameter because every caller of `pandocAvailable` would otherwise have to
 * thread it through - the whole point of this module is that it is not.
 */
import { spawn as nodeSpawn } from 'node:child_process';
let spawnImpl: typeof nodeSpawn = nodeSpawn;

/** 测试用：替换 spawn 实现。传 null 恢复真实实现。 */
export function setSpawnForTest(fn: typeof nodeSpawn | null): void {
  spawnImpl = fn ?? nodeSpawn;
  pandocProbe = null;
}