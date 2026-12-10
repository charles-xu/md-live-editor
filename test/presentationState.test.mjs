import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  makePresentationState, parsePresentationState, clampSelection, isRestorable, mergeState,
} = await import('../dist/test/presentationState.js');

test('往返一致', () => {
  const state = makePresentationState(7, { from: 120, to: 120 }, 3400);
  assert.deepEqual(parsePresentationState(JSON.parse(JSON.stringify(state))), state);
});

test('拒绝错误版本、坏选区与垃圾输入', () => {
  const base = makePresentationState(1, { from: 0, to: 0 }, 0);
  assert.equal(parsePresentationState({ ...base, v: 99 }), null, '版本不符 → 不恢复');
  assert.equal(parsePresentationState({ ...base, selection: { from: 0, to: 0, extra: 1 } }), null);
  assert.equal(parsePresentationState(undefined), null);
  assert.equal(parsePresentationState('nope'), null);
  assert.equal(parsePresentationState(null), null);
  // 未知的**顶层**键不再导致整份拒绝：setState 是共享的袋子，别的功能也会往里写。
  // 这条曾经把选区与滚动位置一起丢掉（见「同一条 webview 状态里还有别的键时」）。
  assert.deepEqual(parsePresentationState({ ...base, content: '# 偷渡正文' }), base);
});

test('拒绝非有限数与负数', () => {
  assert.equal(parsePresentationState({ v: 1, documentVersion: NaN, selection: { from: 0, to: 0 }, scrollTop: 0 }), null);
  assert.equal(parsePresentationState({ v: 1, documentVersion: 1, selection: { from: -5, to: 0 }, scrollTop: 0 }), null);
  assert.equal(parsePresentationState({ v: 1, documentVersion: 1, selection: { from: 0, to: 0 }, scrollTop: -1 }), null);
});

test('光标夹进当前文档且 from<=to', () => {
  assert.deepEqual(clampSelection({ from: 900, to: 1000 }, 100), { from: 100, to: 100 });
  assert.deepEqual(clampSelection({ from: 50, to: 10 }, 100), { from: 50, to: 50 });
  assert.deepEqual(clampSelection({ from: -1, to: -1 }, 100), { from: 0, to: 0 });
});

test('同一条 webview 状态里还有别的键时也必须能恢复', () => {
  // 这是一条**回归测试**，对应一个真实丢过数据的缺陷。
  //
  // `vscode.setState` 是**一个共享的袋子**：选区/滚动、拼写忽略词、工具栏折叠、
  // 缩放档位都写在同一个对象里。旧实现遇到未知键就整份拒绝，于是只要用户点过
  // 「忽略此词」，下一次切标签页回来选区与滚动位置就全丢——而且不报任何错。
  const ps = makePresentationState(5, { from: 12, to: 18 }, 900);
  const withSiblings = {
    ...ps,
    spellState: { ignored: { typo: true }, enabled: false },
    toolbarHidden: true,
    zoom: 1.5,
  };
  assert.deepEqual(parsePresentationState(withSiblings), ps, '兄弟键不该让整份状态失效');
});

test('选区对象本身仍然严格：多一个键就不是我们写的那一份', () => {
  // 宽松只放宽到「顶层兄弟键」。选区是恢复光标的直接依据，它被别的东西改过就
  // 宁可放弃恢复，也不能猜。
  const ps = makePresentationState(1, { from: 0, to: 0 }, 0);
  assert.equal(parsePresentationState({ ...ps, selection: { from: 0, to: 0, extra: 1 } }), null);
});

test('mergeState 保留其他键，且不修改传入对象', () => {
  const current = { documentVersion: 3, zoom: 2, spellState: { ignored: {} } };
  const merged = mergeState(current, { toolbarHidden: true });
  assert.equal(merged.documentVersion, 3, '别的功能的键必须原样留着');
  assert.equal(merged.zoom, 2);
  assert.deepEqual(merged.spellState, { ignored: {} });
  assert.equal(merged.toolbarHidden, true);
  assert.equal(current.toolbarHidden, undefined, '不能就地改传入的对象');
});

test('mergeState 吃下空/损坏的当前状态', () => {
  for (const bad of [undefined, null, 'nope', 42, []]) {
    const merged = mergeState(bad, { zoom: 1.25 });
    assert.deepEqual(merged, { zoom: 1.25 }, `${JSON.stringify(bad)} → 应当退化成只有补丁`);
  }
});

test('mergeState 后写的那一方获胜，但不会把别人抹掉', () => {
  const base = mergeState({ a: 1 }, { b: 2 });
  const next = mergeState(base, { a: 9 });
  assert.deepEqual(next, { a: 9, b: 2 });
});


test('只允许同版本或拆毁前刷新的那一版', () => {
  const state = makePresentationState(10, { from: 1, to: 1 }, 0);
  assert.ok(isRestorable(state, 10));
  assert.ok(isRestorable(state, 11));
  assert.equal(isRestorable(state, 12), false);
  assert.equal(isRestorable(state, 9), false);
});
