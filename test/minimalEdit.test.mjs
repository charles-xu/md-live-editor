import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeMinimalTextReplacement, applyReplacement } from '../dist/sync.js';

const cases = [
  ['hello world', 'hello brave world'],
  ['a\r\nb', 'aX\r\nb'],
  ['a\r\nb', 'a\r\nXb'],
  ['a\r\n\r\nb', 'a\r\nX\r\nb'],
  ['😀 abc', '😀 def'],
  ['中文测试', '中文 测试'],
  ['same', 'same'],
  ['', 'inserted'],
  ['deleted', ''],
  ['line1\nline2\nline3', 'line1\nline2-changed\nline3'],
  ['x'.repeat(5000) + 'y', 'x'.repeat(5000) + 'z'],
];

test('replacement reproduces the target exactly', () => {
  for (const [source, target] of cases) {
    const r = computeMinimalTextReplacement(source, target);
    if (r === null) {
      assert.equal(source, target);
      continue;
    }
    assert.equal(applyReplacement(source, r), target, `source=${JSON.stringify(source)}`);
    assert.ok(r.startOffset <= r.endOffset);
    assert.ok(r.endOffset <= source.length);
  }
});

test('never splits a CRLF delimiter', () => {
  for (const [source, target] of cases) {
    const r = computeMinimalTextReplacement(source, target);
    if (!r) continue;
    for (const offset of [r.startOffset, r.endOffset]) {
      if (offset <= 0 || offset >= source.length) continue;
      assert.ok(
        !(source[offset - 1] === '\r' && source[offset] === '\n'),
        `boundary ${offset} splits CRLF in ${JSON.stringify(source)}`
      );
    }
  }
});

test('never splits a surrogate pair', () => {
  const source = '😀 tail';
  const target = '😁 tail';
  const r = computeMinimalTextReplacement(source, target);
  assert.ok(r);
  for (const offset of [r.startOffset, r.endOffset]) {
    if (offset <= 0 || offset >= source.length) continue;
    const before = source.charCodeAt(offset - 1);
    const after = source.charCodeAt(offset);
    assert.ok(!(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff));
  }
  assert.equal(applyReplacement(source, r), target);
});

test('keeps the largest safe shared prefix and suffix', () => {
  const r = computeMinimalTextReplacement('aaaXbbb', 'aaaYbbb');
  assert.ok(r);
  assert.equal(r.startOffset, 3);
  assert.equal(r.endOffset, 4);
  assert.equal(r.text, 'Y');
});
