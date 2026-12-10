/**
 * The sample document, kept as a JS string.
 *
 * It must NOT live as a `.md` file in the repo on this machine: the local
 * transparent-encryption driver rewrites `.md` bytes on copy, so a
 * committed fixture arrives polluted or as ciphertext. The test writes it from
 * inside the VS Code process with `workspace.fs`, which the driver handles
 * transparently.
 */
export const SAMPLE = `# 1 范围

本文档规定了示例服务的功能规范。

- 适用对象：研发、测试
- 版本：v0.6

## 1.1 术语

| 术语 | 定义 |
|------|------|
| API | 应用程序接口 |
| CLI | 命令行接口 |

\`\`\`mermaid
graph LR
  草稿 --> 评审 --> 发布
\`\`\`

- [ ] 待办事项
- [x] 已完成事项

行内公式 $E = mc^2$ 与 <mark>高亮</mark>。
`;

/**
 * Second sample: the constructs added in M3. `[toc]` is the interesting one -
 * a plain paragraph gets escaped to `\[toc\]`, which still renders but stops
 * being a TOC marker for every other tool.
 */
export const SAMPLE_TOC = `# 手册

[toc]

## 第一章

| 项 | 值 |
|----|----|
| A  | 1  |

## 第二章

正文。
`;
