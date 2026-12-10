import { test } from 'node:test';
import assert from 'node:assert/strict';

const { detectInlineHtmlLoss, summarizeLoss } = await import('../dist/test/sync.js');

test('纯 Markdown 无告警', () => {
  const report = detectInlineHtmlLoss('# 标题\n\n**粗体** 与 [链接](https://x.test)\n');
  assert.equal(report.total, 0);
  assert.equal(summarizeLoss(report), '');
});

test('块级 HTML 不算丢失（preservedHtml 原样保留）', () => {
  const report = detectInlineHtmlLoss('<div align="center">\n\n正文\n\n</div>\n');
  assert.equal(report.total, 0, JSON.stringify(report));
});

test('HTML 注释不算丢失', () => {
  assert.equal(detectInlineHtmlLoss('段落\n\n<!-- 给下一个编辑者的说明 -->\n').total, 0);
});

test('行内 <mark> 记为格式丢失（只数开标签）', () => {
  const report = detectInlineHtmlLoss('这是 ==高亮== 和 <mark>标记</mark> 文字\n');
  assert.equal(report.total, 1, JSON.stringify(report));
  assert.equal(report.findings[0].tag, 'mark');
  assert.equal(report.findings[0].formattingOnly, true);
  assert.equal(report.semantic, false);
});

test('<span> 无论有无 style 都算格式丢失（Markdown 无对应语法）', () => {
  assert.ok(detectInlineHtmlLoss('文字 <span style="color:red">红</span>\n').total >= 1);
  assert.equal(detectInlineHtmlLoss('文字 <span>普通</span>\n').findings[0].formattingOnly, true);
});

test('<u> 不算可保留：TipTap 有下划线 mark，但 Markdown 没有下划线语法', () => {
  const report = detectInlineHtmlLoss('文字 <u>下划线</u>\n');
  assert.equal(report.findings[0].tag, 'u');
  assert.equal(report.findings[0].formattingOnly, true);
});

test('无 href 的 <a name> 锚点是语义丢失', () => {
  const report = detectInlineHtmlLoss('<a name="sec1"></a>\n\n# 标题\n');
  assert.equal(report.semantic, true);
  assert.equal(report.findings[0].formattingOnly, false);
});

test('闭合标签不重复计数', () => {
  const report = detectInlineHtmlLoss('看 <a href="https://x.test">这里</a>\n');
  assert.equal(report.total, 0, JSON.stringify(report));
});

test('行内 <video> / <iframe> 是语义丢失', () => {
  const report = detectInlineHtmlLoss('文字 <video src="a.mp4"></video> 结束\n');
  assert.equal(report.semantic, true);
});

test('计数按标签聚合，语义丢失排在前，摘要只列前四个', () => {
  const src = '<u>a</u> <u>b</u> <u>c</u> <kbd>k</kbd> <sub>s</sub> <abbr title="x">y</abbr> <font>z</font>\n';
  const report = detectInlineHtmlLoss(src);
  const u = report.findings.find(f => f.tag === 'u');
  assert.equal(u.count, 3);
  assert.equal(u.formattingOnly, true);
  // sub 是语义丢失（上下标改变含义），必须排在纯格式丢失前面。
  assert.equal(report.findings[0].tag, 'sub');
  assert.equal(report.semantic, true);
  assert.equal(summarizeLoss(report).split('、').length, 4);
});

test('空文档与无尖括号文档不抛异常', () => {
  for (const src of ['', '\n\n', '普通中文段落。\n']) {
    assert.equal(detectInlineHtmlLoss(src).total, 0);
  }
});
