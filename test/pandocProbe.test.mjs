/**
 * pandoc 探测：异步 + 缓存。
 *
 * ── 为什么这值得单独测 ──
 *
 * 原来的实现是 `spawnSync('pandoc', ['--version'])`，它卡的是**扩展宿主主线程**。
 * 实测单次 71~160ms，而按一次「导出」会连问两次（`exportBlocker` 一次，提交分支
 * 又一次），用户感受到的就是按钮按下去界面先僵一下。
 *
 * 这条测试钉住三件事：
 *   1. 探测是异步的（调用立刻返回，不同步等进程退出）；
 *   2. 成功结果被缓存——同一次会话里第二次问不再起进程；
 *   3. 失败**不**缓存——用户装完 pandoc 再点一次必须立刻好用。
 *
 * 用可注入的假 spawn（`setSpawnForTest`）而不是真 pandoc：判据是「问了几次、
 * 缓存对不对」，与这台机器装没装 pandoc 无关，测试因此在任何环境都成立。
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

const { pandocAvailable, resetPandocCache, setSpawnForTest } = await import('../dist/test/pandocProbe.js');

/**
 * 造一个假的 spawn：不真的起进程，只记次数，并按给定退出码在下一 tick 触发事件。
 *
 * 形状要贴合真实 `child_process.spawn` 到我们用到的程度：返回一个能 `on('close')`
 * / `on('error')` 的对象。
 */
function fakeSpawn({ exitCode = 0, failToSpawn = false, delayMs = 5 } = {}) {
  const calls = [];
  const impl = (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const child = new EventEmitter();
    // 真实 spawn 在这些事件之前就把对象返回了，调用方同步拿不到结果。
    setTimeout(() => {
      if (failToSpawn) child.emit('error', new Error('ENOENT'));
      else child.emit('close', exitCode);
    }, delayMs);
    return child;
  };
  return { impl, calls };
}

beforeEach(() => {
  resetPandocCache();
});

test('成功后缓存：连续问三次只起一个进程', async () => {
  const fake = fakeSpawn({ exitCode: 0 });
  setSpawnForTest(fake.impl);
  try {
    assert.equal(await pandocAvailable(), true);
    assert.equal(await pandocAvailable(), true);
    assert.equal(await pandocAvailable(), true);
    assert.equal(fake.calls.length, 1, '后两次必须走缓存，不能再起进程');
    assert.equal(fake.calls[0].cmd, 'pandoc');
  } finally {
    setSpawnForTest(null);
  }
});

test('失败不缓存：下次必须重新探测（否则装完 pandoc 也永远报缺）', async () => {
  const fake = fakeSpawn({ exitCode: 1 });
  setSpawnForTest(fake.impl);
  try {
    assert.equal(await pandocAvailable(), false);
    assert.equal(fake.calls.length, 1);
    assert.equal(await pandocAvailable(), false);
    assert.equal(fake.calls.length, 2, '失败结果不能缓存');
  } finally {
    setSpawnForTest(null);
  }
});

test('起不来（ENOENT）时 resolve false，不抛异常', async () => {
  const fake = fakeSpawn({ failToSpawn: true });
  setSpawnForTest(fake.impl);
  try {
    assert.equal(await pandocAvailable(), false);
  } finally {
    setSpawnForTest(null);
  }
});

test('并发调用共享同一个探测，不会起两个进程', async () => {
  const fake = fakeSpawn({ exitCode: 0, delayMs: 10 });
  setSpawnForTest(fake.impl);
  try {
    const [a, b] = await Promise.all([pandocAvailable(), pandocAvailable()]);
    assert.equal(a, true);
    assert.equal(b, true);
    assert.equal(fake.calls.length, 1, '并发的两次必须共用一个 Promise');
  } finally {
    setSpawnForTest(null);
  }
});

test('探测是异步的：调用立刻返回，不等进程退出', async () => {
  const fake = fakeSpawn({ exitCode: 0, delayMs: 50 });
  setSpawnForTest(fake.impl);
  try {
    const started = Date.now();
    const probe = pandocAvailable();
    const returnedAfter = Date.now() - started;
    assert.ok(probe instanceof Promise, '必须返回 Promise');
    // 旧实现是 spawnSync：调用期间主线程完全停住。这里要求调用在进程退出**之前**
    // 就返回，且不带同步等待（50ms 的假进程，返回应远早于此）。
    assert.ok(returnedAfter < 20, `调用应在几毫秒内返回，实际 ${returnedAfter}ms`);
    assert.equal(await probe, true);
  } finally {
    setSpawnForTest(null);
  }
});

test('缓存被清掉后会重新探测', async () => {
  const fake = fakeSpawn({ exitCode: 0 });
  setSpawnForTest(fake.impl);
  try {
    await pandocAvailable();
    assert.equal(fake.calls.length, 1);
    resetPandocCache();
    await pandocAvailable();
    assert.equal(fake.calls.length, 2);
  } finally {
    setSpawnForTest(null);
  }
});