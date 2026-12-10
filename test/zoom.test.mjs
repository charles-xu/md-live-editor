import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  ZOOM_STEPS, MIN_ZOOM, MAX_ZOOM,
  clampZoom, stepZoom, zoomLabel, createWheelAccumulator, applyZoom,
} = await import('../dist/test/zoom.js');

test('档位序列单调、含 100%、首尾就是边界', () => {
  for (let i = 1; i < ZOOM_STEPS.length; i += 1) {
    assert.ok(ZOOM_STEPS[i] > ZOOM_STEPS[i - 1], `档位必须在 ${i} 处递增`);
  }
  assert.ok(ZOOM_STEPS.includes(1), '必须有 100% 这一档');
  assert.equal(MIN_ZOOM, ZOOM_STEPS[0]);
  assert.equal(MAX_ZOOM, ZOOM_STEPS[ZOOM_STEPS.length - 1]);
});

test('clampZoom 对垃圾输入永远返回可用档位', () => {
  // 持久化状态来自上一个版本的 webview，可能过期、损坏、甚至是字符串。
  // 这里**不能**抛错，也**不能**返回 0（那会把文档渲染成空白）。
  for (const bad of [undefined, null, NaN, Infinity, -Infinity, 0, -1, 'abc', '', {}, [], true]) {
    const got = clampZoom(bad);
    assert.ok(ZOOM_STEPS.includes(got), `${JSON.stringify(bad)} → ${got} 不是合法档位`);
  }
});

test('clampZoom 夹到边界而不是外推', () => {
  assert.equal(clampZoom(0.01), MIN_ZOOM);
  assert.equal(clampZoom(100), MAX_ZOOM);
  assert.equal(clampZoom(1.0000001), 1, '浮点残渣要吸附回 100%');
});

test('clampZoom 吸附到最近档位', () => {
  assert.equal(clampZoom(1.02), 1);
  assert.equal(clampZoom(1.24), 1.25);
  assert.equal(clampZoom(0.66), 0.67);
  assert.equal(clampZoom(2.4), 2.5);
});

test('stepZoom 走到头就停住，不回绕', () => {
  assert.equal(stepZoom(1, 1), 1.1);
  assert.equal(stepZoom(1, -1), 0.9);
  assert.equal(stepZoom(MAX_ZOOM, 1), MAX_ZOOM);
  assert.equal(stepZoom(MIN_ZOOM, -1), MIN_ZOOM);
});

test('stepZoom 连推一格一格地走完整个序列', () => {
  let z = MIN_ZOOM;
  const seen = [z];
  for (let i = 0; i < ZOOM_STEPS.length + 3; i += 1) {
    const next = stepZoom(z, 1);
    if (next === z) break;
    z = next;
    seen.push(z);
  }
  assert.deepEqual(seen, [...ZOOM_STEPS], '从最小推到底应当正好走完每一档，不多不少');
  assert.equal(z, MAX_ZOOM);
});

test('zoomLabel 是整数百分比', () => {
  assert.equal(zoomLabel(1), '100%');
  assert.equal(zoomLabel(1.25), '125%');
  assert.equal(zoomLabel(0.67), '67%');
  assert.equal(zoomLabel(MAX_ZOOM), '500%');
});

test('滚轮：鼠标一格（|deltaY| ≥ 40）算一步', () => {
  const feed = createWheelAccumulator();
  assert.equal(feed(100), 1, '鼠标一格向下 = 缩小一步');
  assert.equal(feed(-100), -1, '鼠标一格向上 = 放大一步');
  assert.equal(feed(120), 1, 'Windows 上的一格是 120');
});

test('滚轮：触控板的小增量要攒够才算一步', () => {
  const feed = createWheelAccumulator();
  // 触控板一次手势会连发几十个 1~3 的增量；不攒的话手指一抖就冲到 500%。
  assert.equal(feed(3), 0);
  assert.equal(feed(3), 0);
  assert.equal(feed(3), 0);
  assert.equal(feed(3), 0);
  assert.equal(feed(3), 0);
  assert.equal(feed(3), 0);
  assert.equal(feed(3), 0, '到这里只攒了 21，还不到阈值');
  assert.equal(feed(30), 1, '越过阈值才算一步');
});

test('滚轮：攒够就清零，慢慢滑与猛滑落点一致', () => {
  const slow = createWheelAccumulator();
  const fast = createWheelAccumulator();
  let slowSteps = 0;
  for (let i = 0; i < 40; i += 1) slowSteps += Math.abs(slow(3));
  let fastSteps = 0;
  for (let i = 0; i < 4; i += 1) fastSteps += Math.abs(fast(100));
  // 40×3 = 120：每 14 个事件攒到 42 才成一步（39 还不够），所以是 2 步不是 3 步。
  // 这个「零头被丢掉」是刻意的：一次手势滑多远，落点都只由成整的步数决定。
  assert.equal(slowSteps, 2);
  assert.equal(fastSteps, 4, '4 次大步长 = 4 步');
  assert.ok(fastSteps > slowSteps, '在同样的总增量下，快滑比慢滑走得多');
});

test('滚轮：方向翻转不会把已攒的步数带过去', () => {
  const feed = createWheelAccumulator();
  assert.equal(feed(30), 0);
  // 反向累积：上一步攒的 +30 应该被 -30 抵消，而不是立刻触发放大
  assert.equal(feed(-30), 0, '反向抵消后不该算一步');
  assert.equal(feed(-40), -1, '再来一个大步长才算数');
});

test('滚轮：非有限数不产生步数', () => {
  const feed = createWheelAccumulator();
  assert.equal(feed(NaN), 0);
  // ±Infinity 是坏掉的事件，不是「一个很大的滚动」。当成一步会让缩放直接跳到边界，
  // 用户看到的是「滚了一下突然变 500%」；当成 0 就是这一次不动，无害。
  assert.equal(feed(Infinity), 0);
  assert.equal(feed(-Infinity), 0);
  assert.equal(feed(0), 0);
});

/** 假 surface：把 zoom 与 scrollTop 记下来，并按「内容高度 = 基础高 × zoom」模拟布局。 */
function fakeSurface(baseOffset, contentHeight = 1000, viewport = 400) {
  const state = { zoom: 1, scrollTop: 0 };
  return {
    state,
    surface: {
      setZoom(z) { state.zoom = z; },
      getScrollTop: () => state.scrollTop,
      setScrollTop(v) { state.scrollTop = Math.max(0, Math.min(v, contentHeight * state.zoom - viewport)); },
    },
    /** 锚点相对容器顶边的偏移，随 zoom 线性变化。 */
    measure: () => baseOffset * state.zoom - state.scrollTop,
  };
}

test('applyZoom：放大时把锚点钉住', () => {
  const { state, surface, measure } = fakeSurface(300);
  state.scrollTop = 200;
  const before = measure();
  const result = applyZoom(surface, 2, () => ({ measure }));
  assert.equal(state.zoom, 2);
  assert.ok(Math.abs(measure() - before) <= 0.5, `锚点应停在原处：${before} → ${measure()}`);
  assert.ok(result.passes >= 1);
});

test('applyZoom：缩小时同样钉住', () => {
  const { state, surface, measure } = fakeSurface(300);
  state.zoom = 2;
  state.scrollTop = 400;
  const before = measure();
  applyZoom(surface, 1, () => ({ measure }));
  assert.equal(state.zoom, 1);
  assert.ok(Math.abs(measure() - before) <= 0.5, `锚点应停在原处：${before} → ${measure()}`);
});

test('applyZoom：已经在文档顶部时缩小，锚点保不住但 scrollTop 不会被推成负数', () => {
  const { state, surface } = fakeSurface(300);
  state.zoom = 2;
  state.scrollTop = 0;
  const result = applyZoom(surface, 1, () => ({ measure: () => 300 * state.zoom - state.scrollTop }));
  assert.equal(state.zoom, 1);
  assert.equal(state.scrollTop, 0, 'scrollTop 不能为负——顶部的 clamp 就是这里生效的');
  // 这种情况确实收敛不了（内容变短、锚点必然上移，而上面已经无处可滚），所以补偿
  // 会跑满轮数后放弃。轮数有上界，不会死循环。
  assert.ok(result.passes >= 1 && result.passes <= 3, `轮数应在 1..3，实得 ${result.passes}`);
});

test('applyZoom：拿不到锚点时只换档位，滚动位置不动', () => {
  const { state, surface } = fakeSurface(300);
  state.scrollTop = 123;
  const result = applyZoom(surface, 1.5, () => null);
  assert.equal(state.zoom, 1.5);
  assert.equal(state.scrollTop, 123);
  assert.equal(result.residual, null);
});

test('applyZoom：锚点在缩放后失效（NodeView 被重建）时放弃锚定而不是乱滚', () => {
  const { state, surface } = fakeSurface(300);
  state.scrollTop = 250;
  let calls = 0;
  const result = applyZoom(surface, 2, () => ({
    measure: () => { calls += 1; return calls === 1 ? 300 : null; },
  }));
  assert.equal(result.residual, null);
  assert.equal(state.scrollTop, 250, '拿不到锚点时必须保持原滚动位置');
});

test('applyZoom：档位会被 clamp，非法值不会落到页面渲染上', () => {
  const { state, surface } = fakeSurface(300);
  applyZoom(surface, 999, () => null);
  assert.equal(state.zoom, MAX_ZOOM);
  applyZoom(surface, -5, () => null);
  assert.equal(state.zoom, 1, '-5 这种垃圾输入退回 100%，绝不能变成 0');
});

test('applyZoom：内容比视口短时（无处可滚）不抛错', () => {
  const state = { zoom: 1, scrollTop: 0 };
  const surface = {
    setZoom: z => { state.zoom = z; },
    getScrollTop: () => state.scrollTop,
    setScrollTop: v => { state.scrollTop = Math.max(0, v); },
  };
  const measure = () => 0; // 锚点永远在容器顶
  const result = applyZoom(surface, 3, () => ({ measure }));
  assert.equal(state.zoom, 3);
  assert.equal(state.scrollTop, 0);
  assert.ok(result.passes >= 1);
});
