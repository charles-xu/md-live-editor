import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitFrontMatter, joinFrontMatter, linesAboveBody } from '../dist/test/frontmatter.js';

test('front matter survives byte-identically', () => {
  const src = '---\ntitle: 示例规范\nversion: v0.6\n---\n\n# 1 范围\n';
  const split = splitFrontMatter(src);
  assert.equal(split.frontMatter, '---\ntitle: 示例规范\nversion: v0.6\n---\n');
  assert.equal(split.body, '# 1 范围\n');
  assert.equal(split.bodyPrefix, '\n');
  assert.equal(joinFrontMatter(split.frontMatter, split.body, split.bodyPrefix), src);
});

test('CRLF front matter keeps its line endings', () => {
  const src = '---\r\na: 1\r\n---\r\n\r\nbody\r\n';
  const split = splitFrontMatter(src);
  assert.equal(split.frontMatter, '---\r\na: 1\r\n---\r\n');
  assert.equal(joinFrontMatter(split.frontMatter, split.body, split.bodyPrefix), src);
});

test('a body edit does not touch the metadata', () => {
  const src = '---\ntitle: X\n---\n\n# old\n';
  const split = splitFrontMatter(src);
  const edited = joinFrontMatter(split.frontMatter, '# new\n');
  assert.ok(edited.startsWith('---\ntitle: X\n---\n'));
});

test('no front matter is a no-op', () => {
  const src = '# just a heading\n';
  assert.equal(splitFrontMatter(src).frontMatter, null);
  assert.equal(joinFrontMatter(null, src), src);
});

test('an unterminated block is never swallowed', () => {
  const src = '---\ntitle: broken\nstill body\n';
  assert.equal(splitFrontMatter(src).frontMatter, null);
});

test('~~~ front matter is recognized too', () => {
  const src = '~~~\na: 1\n~~~\nbody\n';
  assert.equal(splitFrontMatter(src).frontMatter, '~~~\na: 1\n~~~\n');
});

test('split then join is the identity', () => {
  const documents = [
    '---\ntitle: X\n---\n\n# 1 范围\n',
    '---\ntitle: X\n---\n# no blank line\n',
    '---\ntitle: X\n---\n',
    '---\ntitle: X\n---\n\n\n\nbody\n',
    '---\r\na: 1\r\n---\r\n\r\nbody\r\n',
    '# no front matter at all\n',
    '---\nnot closed\n',
    '---\n---\n\nafter\n',
    '~~~\na: 1\n~~~\nbody\n',
    '--- \t\nspaced delimiter\n---\nbody\n',
  ];
  for (const source of documents) {
    const split = splitFrontMatter(source);
    assert.equal(joinFrontMatter(split.frontMatter, split.body, split.bodyPrefix), source, JSON.stringify(source));
  }
});

test('a serializer that drops the blank line still round-trips', () => {
  const split = splitFrontMatter('---\na: 1\n---\n\n# old\n');
  assert.equal(split.bodyPrefix, '\n');
  assert.equal(split.body, '# old\n');
  assert.equal(joinFrontMatter(split.frontMatter, '# new\n', split.bodyPrefix), '---\na: 1\n---\n\n# new\n');
});

test('no blank line after the delimiter is preserved as-is', () => {
  const split = splitFrontMatter('---\na: 1\n---\n# tight\n');
  assert.equal(split.bodyPrefix, '');
  assert.equal(joinFrontMatter(split.frontMatter, split.body, split.bodyPrefix), '---\na: 1\n---\n# tight\n');
});

/**
 * 三处联动的换算口径：渲染区内部的行号是「正文行」（它根本看不到 front matter），
 * 源码区与大纲说的是「文件行」。差一个数就是「大纲高亮上一章」，而且只在**有
 * front matter 的文档**上出现——规范文档几乎都有，所以这条必须钉死。
 */
test('正文上方行数：文件行 = 正文行 + 这个数', () => {
  // 三行 front matter（含两个分隔符）+ 一个空行 = 正文从第 5 行（1-based）开始。
  const src = '---\ntitle: X\n---\n\n# 1 范围\n';
  assert.equal(linesAboveBody('---\ntitle: X\n---\n', '\n'), 4);
  // 上面 4 行 + 正文第 1 行 = 文件第 5 行，与肉眼数的一致。
  const lines = src.split('\n');
  assert.equal(lines[linesAboveBody('---\ntitle: X\n---\n', '\n')], '# 1 范围');

  // 没有空行时正文紧贴分隔符。
  assert.equal(linesAboveBody('---\ntitle: X\n---\n', ''), 3);

  // 没有 front matter：偏移必须是 0，否则无 front matter 的文档会整体错位。
  assert.equal(linesAboveBody(null, ''), 0);

  // CRLF 不能让行数少算一行。
  const crlf = splitFrontMatter('---\r\na: 1\r\n---\r\n\r\nbody\r\n');
  assert.equal(linesAboveBody(crlf.frontMatter, crlf.bodyPrefix), 4);
});

test('正文行与文件行往返一致', () => {
  const cases = [
    '---\ntitle: X\n---\n\n# a\n',
    '---\ntitle: X\n---\n# tight\n',
    '# no front matter\n',
    '~~~\na: 1\n~~~\n\nbody\n',
  ];
  for (const source of cases) {
    const split = splitFrontMatter(source);
    const offset = linesAboveBody(split.frontMatter, split.bodyPrefix);
    // 正文第一行（1-based 1）换算回文件行后，必须真的落在正文首行上。
    const fileLines = source.split('\n');
    const bodyLines = split.body.split('\n');
    assert.equal(
      fileLines[offset + 1 - 1],
      bodyLines[0],
      `${JSON.stringify(source)}: offset=${offset} 换算错了`
    );
  }
});
