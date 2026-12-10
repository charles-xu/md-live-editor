/**
 * 查找替换的查询编译与匹配算术（`src/webview/searchQuery.ts`）。
 *
 * 这些是 DOM 无关闭的纯函数，而它们出错的方式全都**不会**报错：整个词匹配包错
 * 位置就静默地少匹配，零长命中漏掉就把文档改烂。所以逐条钉住。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  DEFAULT_FLAGS,
  escapeRegExp,
  compileQuery,
  findMatches,
  expandReplacement,
  nextMatchIndex,
  previousMatchIndex,
} = await import('../dist/test/searchQuery.js');

const flags = overrides => ({ ...DEFAULT_FLAGS, ...overrides });

test('默认不区分大小写、字面匹配', () => {
  const matches = findMatches('Foo foo FOO', 'foo', flags({}));
  assert.deepEqual(matches.map(m => m.from), [0, 4, 8]);
});

test('区分大小写只命中同形的', () => {
  const matches = findMatches('Foo foo FOO', 'foo', flags({ caseSensitive: true }));
  assert.deepEqual(matches.map(m => m.text), ['foo']);
});

test('字面模式下正则元字符按字面走', () => {
  // 用户搜 `a.b` 意思是那三个字符，不是「a、任意字符、b」。
  assert.deepEqual(findMatches('a.b axb a.b', 'a.b', flags({})).length, 2);
  // 反过来，正则模式下同一个查询应当**两种都命中**。
  assert.deepEqual(findMatches('a.b axb a.b', 'a.b', flags({ regex: true })).length, 3);
});

test('全词匹配不会把子串当命中', () => {
  const text = 'cat category cat.';
  assert.deepEqual(findMatches(text, 'cat', flags({})).length, 3, '不全词时三处都该中');
  assert.deepEqual(
    findMatches(text, 'cat', flags({ wholeWord: true })).map(m => m.from),
    [0, 13],
    '全词时只该中两个独立的 cat'
  );
});

test('全词匹配对含或的正则也成立（靠 (?:…) 包住）', () => {
  // `\ba|b\b` 这种写法会退化成「以 a 开头 或 以 b 结尾」，等于没有全词。
  // 注意得在正则模式下测：字面模式里 `|` 就是那个竖线字符，没有「或」可言。
  // `catapult` 里的 `cat` 不该命中 —— 那正是全词开关存在的意义。
  const matches = findMatches('cat dog catapult', 'cat|dog', flags({ regex: true, wholeWord: true }));
  assert.deepEqual(matches.map(m => m.text), ['cat', 'dog']);
});

test('全词匹配对中文查询不加 \\b（加了会对着一篇好文档报「无结果」）', () => {
  // `\b` 是相对 `\w` = [A-Za-z0-9_] 定义的：两个汉字之间永远没有边界，
  // `\b范围\b` 匹配不到任何东西。中文本来也没有空格分词，所以原样匹配才对。
  const matches = findMatches('范围与作用范围', '范围', flags({ wholeWord: true }));
  assert.deepEqual(matches.map(m => m.from), [0, 5]);
});

test('正则写了一半不算错，只是不匹配', () => {
  // 打一半的正则（`[a-`）是**正常输入状态**，抛错会让输入框每敲一下弹一次红。
  assert.equal(compileQuery('[a-', flags({ regex: true })), null);
  assert.deepEqual(findMatches('abc', '[a-', flags({ regex: true })), []);
});

test('空查询不匹配任何东西（否则替换全部会插满整个文档）', () => {
  assert.equal(compileQuery('', flags({})), null);
  assert.deepEqual(findMatches('abc', '', flags({})), []);
});

test('零长命中被丢掉：`a*` 不会在每两个字符之间都插一次替换', () => {
  const matches = findMatches('bbb', 'a*', flags({ regex: true }));
  assert.deepEqual(matches, [], '零长命中全部丢掉');
  const mixed = findMatches('a b a', 'a*', flags({ regex: true }));
  assert.deepEqual(mixed.map(m => m.from), [0, 4], '只留真正的 `a`');
});

test('替换：字面模式下 $& 就是那两个字符', () => {
  const text = 'a';
  const match = { from: 0, to: 1, text: 'a', groups: [] };
  assert.equal(expandReplacement('$&', match, flags({})), '$&');
  assert.equal(expandReplacement('$&', match, flags({ regex: true })), 'a');
});

test('替换：正则模式支持 $1 与 $&，越界的分组保持字面', () => {
  const text = '2026-12-08';
  const matches = findMatches(text, '(\\d+)-(\\d+)', flags({ regex: true }));
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].groups, ['2026', '12']);
  assert.equal(expandReplacement('$2/$1', matches[0], flags({ regex: true })), '12/2026');
  assert.equal(expandReplacement('$9', matches[0], flags({ regex: true })), '$9', '不存在的分组保持字面');
});

/*
 * `$1` / `$&` 展开（上面 90-96 行）是这里唯一与「替换」有关的算术了。
 *
 * 整段替换的拼接不在这个模块里：产品把匹配的**文档位置**交给一次 ProseMirror
 * 事务去做（`main.ts` 的 bridge.replace），因为字符串层面的拼接对活文档没有意义。
 * 早先这里还有两个函数（`replaceAt` / `replaceAll`）在字符串上做同一件事，但产品
 * 一条路径都没用上——只有测试在调它们。删掉了：为测试保留的重复实现，和真实现
 * 分叉之后会给出**看起来通过**的绿灯。
 */

test('next/previous 命中会绕过两端', () => {
  const matches = [{ from: 0 }, { from: 10 }, { from: 20 }];
  assert.equal(nextMatchIndex(matches, 0), 0, '正好在命中处，从它开始');
  assert.equal(nextMatchIndex(matches, 11), 2);
  assert.equal(nextMatchIndex(matches, 21), 0, '到尾了绕回第一个');
  assert.equal(previousMatchIndex(matches, 10), 0, '往前一个');
  assert.equal(previousMatchIndex(matches, 0), 2, '到开头绕回最后一个');
});

test('escapeRegExp 把整串元字符都照顾到', () => {
  const nasty = '.*+?^${}()|[]\\';
  assert.equal(new RegExp(escapeRegExp(nasty)).test(nasty), true);
  assert.equal(findMatches(nasty, nasty, flags({})).length, 1);
});
