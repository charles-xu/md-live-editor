/**
 * Dictionary coverage and false-positive guardrails.
 *
 * The bug these exist for: `scripts/build-spell.mjs` filtered words with
 * `/^[a-z]{3,12}$/`, which silently dropped
 *   - every 2-letter word (is, of, it, we, to, in, on, at, be, by, do, go, …)
 *   - every 13+ letter word (documentation, implementation, configuration, …)
 * so a normal English sentence came back 34% underlined. Nothing errored; the
 * checker just nagged constantly, which is exactly the failure mode that makes
 * people turn spell-check off.
 *
 * These tests read the SHIPPED dictionary artifact, so a future filter change
 * that reintroduces a length cap fails here rather than in the user's document.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dict = JSON.parse(readFileSync(new URL('../resources/spell/words.min.json', import.meta.url), 'utf8'));
const flat = new Set(Object.values(dict).flat());

test('两字母常用词必须在词典里（曾经的 {3,12} 把它们全丢了）', () => {
  const must = ['is', 'of', 'it', 'we', 'as', 'if', 'to', 'in', 'on', 'at', 'be', 'by',
    'do', 'go', 'he', 'me', 'my', 'no', 'or', 'so', 'up', 'us', 'an', 'am'];
  const missing = must.filter(w => !flat.has(w));
  assert.deepEqual(missing, [], `两字母词被词表过滤掉了：${missing.join(', ')}`);
});

test('13+ 字母的日常词必须在词典里（曾经的 {3,12} 上界把它们全丢了）', () => {
  const must = ['documentation', 'implementation', 'configuration', 'international',
    'understanding', 'communication', 'infrastructure', 'responsibility',
    'characteristics', 'significantly', 'recommendation', 'approximately',
    'automatically', 'investigation', 'straightforward', 'unfortunately',
    'administrative', 'collaboration', 'compatibility', 'comprehensive'];
  const missing = must.filter(w => !flat.has(w));
  assert.deepEqual(missing, [], `长词被词表过滤掉了：${missing.join(', ')}`);
});

test('词表不设人为长度上界（21+ 的怪物词也在，规则统一）', () => {
  // 21+ 只占 0.1MB，但砍掉就要再引入一条边界 —— 而边界正是上面那个 bug 的来源。
  assert.ok(flat.has('acetylcholinesterase'), '21 字母词应保留');
  assert.ok(flat.has('dendrochronologically'), '22 字母词应保留');
  const longest = [...flat].reduce((a, b) => (a.length >= b.length ? a : b));
  assert.ok(longest.length >= 20, `最长词只有 ${longest.length} 字母，说明又加了长度上界`);
});

test('词表规模与内容完整性（回归：任何过滤改动都要重新过一遍）', () => {
  assert.ok(flat.size > 270000, `词表只有 ${flat.size} 词，比预期少（又加了过滤？）`);
});
