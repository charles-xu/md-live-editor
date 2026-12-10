import * as esbuild from 'esbuild';
import fs from 'node:fs';

const watch = process.argv.includes('--watch');
const minify = process.argv.includes('--minify');

/**
 * Hashed chunk names mean a rebuild never OVERWRITES the previous build - it
 * adds a second set beside it. `dist/` therefore accumulated one full graph per
 * build flavour (non-minified from `npm run build`, minified from `package`),
 * and every one of them shipped in the VSIX: measured 416 files / 11.68 MB
 * against 284 files once cleaned. Only the reference closure is live, so the
 * rest is dead weight.
 *
 * A single (non-watch) build starts from an empty directory for that reason.
 * `--watch` must keep it: incremental rebuilds rely on the old chunks existing.
 */
if (!watch) {
  fs.rmSync('dist', { recursive: true, force: true });
}

const base = {
  bundle: true,
  outdir: 'dist',
  sourcemap: !minify,
  minify,
  logLevel: 'info',
  // Fonts referenced by katex.min.css must stay next to the emitted CSS.
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
};

/** Extension host: Node 20, CommonJS, `vscode` stays external. */
const extensionBuild = {
  ...base,
  entryPoints: ['src/extension/index.ts'],
  entryNames: 'extension',
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
};

/**
 * Webview: one self-contained ESM bundle. No CDN anywhere - the CSP only
 * allows cspSource, so a remote script would silently break offline and in
 * Remote-SSH sessions.
 *
 * **代码分割（splitting）是性能要求，不是可选优化。** 首次加载（冷启动）要解析
 * 并执行入口脚本；不拆时它是 9.3MB，实测约 930ms，而正文渲染只要 45–300ms。
 * webview 每次重建都拿新 origin，V8 编译缓存命中不了，这份成本必须省。
 * 四块重依赖改成动态 import，按需加载：
 *   - mermaid（含 elkjs/cytoscape，约 5MB）：文档里出现 mermaid 块才拉；
 *   - 拼写词典（约 3.3MB）：开启拼写检查才拉（默认关）；
 *   - KaTeX（约 485KB）：文档里出现公式才拉；
 *   - lowlight / highlight.js（约 1.4MB）：出现代码块才拉。
 * 入口因此保持在 ~630KB（minify） 。
 *
 * ⚠️ splitting 要求 `format: 'esm'`（已是）且输出必须带 hash 文件名 ——
 * 不加 hash 时两个 chunk 同名会互相覆盖。VS Code 的 webview 按 CSP 加载同源
 * 相对路径的 chunk，实测可用（见 scripts/tmp/perf/probe-csp-dynamic-import.mjs）。
 */
const webviewBuild = {
  ...base,
  entryPoints: ['src/webview/main.ts'],
  entryNames: 'webview',
  chunkNames: 'chunk-[name]-[hash]',
  splitting: true,
  platform: 'browser',
  format: 'esm',
  target: 'chrome132',
};

/** Pure sync layer, also emitted so `node --test` can exercise it directly. */
const syncBuild = {
  ...base,
  entryPoints: ['src/extension/sync/index.ts'],
  entryNames: 'sync',
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
};

const builds = [extensionBuild, webviewBuild, syncBuild];

if (watch) {
  const contexts = await Promise.all(builds.map(config => esbuild.context(config)));
  await Promise.all(contexts.map(context => context.watch()));
  console.log('watching…');
} else {
  await Promise.all(builds.map(config => esbuild.build(config)));
}
