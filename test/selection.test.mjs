import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wordRange, sentenceRange, blockRange, grown, covers, resetSegmenterCache,
} from '../dist/test/selection.js';

const slice = (text, range) => text.slice(range.from, range.to);

test('英文单词边界', () => {
  const text = 'The quick brown fox';
  assert.equal(slice(text, wordRange(text, 1)), 'The', '词内');
  assert.equal(slice(text, wordRange(text, 3)), 'The', '词尾 → 取左边的词');
  assert.equal(slice(text, wordRange(text, 4)), 'quick', '空格之后 → 取右边的词（与 VS Code 一致）');
  assert.equal(slice(text, wordRange(text, 8)), 'quick', '词中');
  assert.equal(slice(text, wordRange(text, 20)), 'fox', '文尾');
});

test('中文按词切分，不是整句', () => {
  const text = '数据库的索引结构';
  const picked = slice(text, wordRange(text, 3));
  assert.ok(picked.length >= 1 && picked.length <= 6, `选中了 ${JSON.stringify(picked)}，明显过宽`);
  assert.notEqual(picked, text, '中文绝不能把整句当成一个词');
});

test('中英混排各归各', () => {
  const text = '使用 API 读取数据';
  assert.equal(slice(text, wordRange(text, 5)), 'API');
  const zh = slice(text, wordRange(text, 9));
  assert.ok(!/[A-Za-z]/.test(zh), `中文位置选中了英文：${zh}`);
});

test('标点位置也有落点', () => {
  const text = 'a, b';
  const range = wordRange(text, 1);
  assert.ok(range.to > range.from, '标点处必须选中点什么');
});

test('空文本不越界', () => {
  assert.deepEqual(wordRange('', 0), { from: 0, to: 0 });
  assert.deepEqual(sentenceRange('', 0), { from: 0, to: 0 });
});

test('英文句子边界', () => {
  const text = 'First one. Second one. Third.';
  assert.equal(slice(text, sentenceRange(text, 3)), 'First one.');
  assert.equal(slice(text, sentenceRange(text, 14)), 'Second one.');
  assert.equal(slice(text, sentenceRange(text, 27)), 'Third.');
});

test('中文句子边界', () => {
  const text = '缓存需要定期清理。过期数据不超过一天！';
  assert.equal(slice(text, sentenceRange(text, 2)), '缓存需要定期清理。');
  assert.equal(slice(text, sentenceRange(text, 12)), '过期数据不超过一天！');
});

test('句子选区不含尾随空格', () => {
  const text = 'A.  B.  C.';
  assert.equal(slice(text, sentenceRange(text, 0)), 'A.');
});

test('没有终止符时整块就是句子', () => {
  const text = '一句没有标点的话';
  assert.equal(slice(text, sentenceRange(text, 3)), text);
});

test('纯标点不算独立句子', () => {
  const text = 'A. B.';
  assert.equal(slice(text, sentenceRange(text, 4)), 'B.');
});

test('块选择就是全文', () => {
  const text = '整段内容';
  assert.deepEqual(blockRange(text), { from: 0, to: text.length });
});

test('重复按同一键要扩大而不是缩回', () => {
  const current = { from: 2, to: 5 };
  assert.deepEqual(grown(current, { from: 0, to: 8 }), { from: 0, to: 8 });
  assert.deepEqual(grown({ from: 0, to: 8 }, { from: 2, to: 5 }), { from: 0, to: 8 });
});

test('covers 判定', () => {
  assert.equal(covers({ from: 0, to: 10 }, { from: 2, to: 5 }), true);
  assert.equal(covers({ from: 3, to: 3 }, { from: 3, to: 3 }), false, '空选区不算覆盖');
});

test('没有 Intl.Segmenter 时退回拉丁词边界', () => {
  const saved = Intl.Segmenter;
  Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true });
  resetSegmenterCache();
  const text = 'The quick brown';
  assert.equal(slice(text, wordRange(text, 8)), 'quick');
  Object.defineProperty(Intl, 'Segmenter', { value: saved, configurable: true });
  resetSegmenterCache();
});
