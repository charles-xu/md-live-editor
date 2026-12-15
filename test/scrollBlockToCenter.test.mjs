import { test } from 'node:test';
import assert from 'node:assert/strict';

const { scrollBlockToCenter, scrollToCenterY } = await import('../dist/test/scrollBlockToCenter.js');

/**
 * jsdom 不做布局，所以这里用假对象把「rect → scrollTop」的换算钉住。
 *
 * 用户报的原话：「当点左边的大纲栏里的章节时，期望对应的章节标题位于屏幕中间」。
 * 之前的实现是 `dom.scrollIntoView({block:'center'})`，单看是对的，但 tiptap 的
 * `focus()` 会在下一帧再跑一次「最近边缘对齐」的滚动，把落点抢回去——在真浏览器
 * 里点靠近文档顶部的章节，标题停在视口顶端（探针实测：视口 346px 高，标题距顶
 * 305px）。这条测试保证换算本身是「块中点对到容器中点」，与那次竞争无关。
 */
function fakeHost({ top = 0, height = 600, scrollTop = 1000 } = {}) {
  const calls = [];
  return {
    calls,
    get scrollTop() { return scrollTop; },
    set scrollTop(value) { scrollTop = value; },
    getBoundingClientRect: () => ({ top, bottom: top + height, height }),
    scrollTo: options => { calls.push(options); scrollTop = options.top; },
  };
}

function fakeBlock({ top, height }) {
  return { getBoundingClientRect: () => ({ top, bottom: top + height, height }) };
}

test('块中点对到容器中点（已经在视口内也照样居中）', () => {
  const host = fakeHost({ top: 100, height: 600, scrollTop: 0 });
  // 块在屏幕上位于 150..190，中点 170；容器可视区 100..700，中点 400。
  const block = fakeBlock({ top: 150, height: 40 });
  scrollBlockToCenter(host, block);
  assert.equal(host.calls.length, 1);
  // 需要把它往下推 (170 - 400) = -230
  assert.equal(host.calls[0].top, -230);
});

test('计算带上现有 scrollTop：结果是绝对位置而不是增量', () => {
  const host = fakeHost({ top: 0, height: 500, scrollTop: 2000 });
  const block = fakeBlock({ top: 800, height: 20 });
  // 块中点 810，容器中点 250，差 +560；已有 2000 → 落点 2560
  scrollBlockToCenter(host, block);
  assert.equal(host.scrollTop, 2560);
});

test('滚到头时不外推成负数：交给浏览器的夹取，写的是目标值', () => {
  // 首页附近的块算出来会是负数；这里断言我们不自己夹到 0，
  // 否则「文档顶部那块」就永远差几像素——夹取是滚动容器自己的事。
  const host = fakeHost({ top: 0, height: 600, scrollTop: 0 });
  const block = fakeBlock({ top: 10, height: 30 });
  scrollBlockToCenter(host, block);
  assert.equal(host.calls[0].top, 10 + 15 - 300);
});

test('没有块时不碰滚动位置', () => {
  const host = fakeHost();
  scrollBlockToCenter(host, null);
  assert.equal(host.calls.length, 0);
});

test('没有容器时退回 scrollIntoView，不抛错', () => {
  let asked = null;
  const block = {
    getBoundingClientRect: () => ({ top: 10, bottom: 30, height: 20 }),
    scrollIntoView: options => { asked = options; },
  };
  scrollBlockToCenter(null, block);
  assert.deepEqual(asked, { block: 'center' });
});

test('块尚未布局（rect 全 0）时不按公式算，交给浏览器的 scrollIntoView', () => {
  // jsdom / 未挂载的块 rect 全是 0。按公式算会把 scrollTop 减掉半个视口，
  // 表现是「点一下跳到文档上方」。这条守住那个退化路径：容器位置不动，
  // 只是让浏览器自己去做（真布局里它拿得到真实 rect）。
  const host = fakeHost({ top: 0, height: 600, scrollTop: 3000 });
  let asked = null;
  const block = {
    getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }),
    scrollIntoView: options => { asked = options; },
  };
  scrollBlockToCenter(host, block);
  assert.equal(host.scrollTop, 3000, '容器不该被挪动');
  assert.equal(host.calls.length, 0, '不该走 scrollTo 这条计算路径');
  assert.deepEqual(asked, { block: 'center' });
});

test('behavior 透传给 scrollTo', () => {
  const host = fakeHost();
  scrollBlockToCenter(host, fakeBlock({ top: 300, height: 20 }), 'auto');
  assert.equal(host.calls[0].behavior, 'auto');
});
/*
 * 查找跳转：命中一律居中。
 *
 * 用户 2026-12-15 报的：「查找的时候，对象没有居于屏幕中央，有时候屏幕中找不到」。
 * 原先的逻辑是「只在距边缘 40px 以内才滚」，命中离边缘还差一点就完全不滚动，
 * 于是它可以在屏幕外，而用户以为「找到了」。这里钉住的是「命中点对到容器中点」。
 */
test('scrollToCenterY：给定的屏幕 Y 对上容器中点', () => {
  const host = fakeHost({ top: 100, height: 600, scrollTop: 1000 });
  // 命中在屏幕上位于 y=250；容器可视区中点 = 100 + 300 = 400。
  scrollToCenterY(host, 250, 'auto');
  assert.equal(host.calls.length, 1);
  assert.equal(host.calls[0].top, 1000 + 250 - 400, '落点应让 y=250 停在容器中线');
});

test('scrollToCenterY：命中已经在正中时 scrollTop 不变', () => {
  const host = fakeHost({ top: 0, height: 600, scrollTop: 500 });
  scrollToCenterY(host, 300, 'auto');
  assert.equal(host.calls[0].top, 500);
});

test('scrollToCenterY：命中在屏幕上方（之前完全不滚的情形）也会被拉到正中', () => {
  // 旧逻辑：coords.top = 120 大于 hostRect.top + 40 = 100，所以「不滚」——
  // 但它在屏幕上方、用户根本看不到。
  const host = fakeHost({ top: 60, height: 600, scrollTop: 2000 });
  scrollToCenterY(host, 120, 'auto');
  assert.equal(host.calls[0].top, 2000 + 120 - (60 + 300));
});

test('scrollToCenterY：没有容器时不抛错、不滚动', () => {
  assert.doesNotThrow(() => scrollToCenterY(null, 100));
});

test('scrollToCenterY：容器没有布局（高度 0）时不动它', () => {
  const host = fakeHost({ top: 0, height: 0, scrollTop: 700 });
  scrollToCenterY(host, 100, 'auto');
  assert.equal(host.calls.length, 0);
  assert.equal(host.scrollTop, 700);
});
