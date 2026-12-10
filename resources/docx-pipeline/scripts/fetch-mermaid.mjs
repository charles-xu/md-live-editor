// scripts/fetch-mermaid.mjs —— 一次性把 mermaid 运行库取到 skill 的 vendor/ 目录
//
// 用法: node scripts/fetch-mermaid.mjs [--version 10.9.1] [--registry https://registry.npmjs.org]
//
// 只从 npm 源下载一个公开前端库包，**不会上传任何文档内容**；取到后渲染全程离线（本机 Chrome/Edge）。
// 版本要求：erDiagram 的中文实体名需要 mermaid >= 11（10.x 会报 got '数'），默认锁 12.1.0。
// 公司网络取不到时的两个办法：
//   1) 在能上网的机器下载 https://registry.npmjs.org/mermaid/-/mermaid-<版本>.tgz，
//      解出 package/dist/mermaid.min.js 放到本 skill 的 vendor/ 目录；
//   2) 设环境变量 MERMAID_LIB=<本地 mermaid.min.js 路径>。
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parseArgs, strOpt, assertNoBare } from './lib/args.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VENDOR = path.join(path.dirname(HERE), 'vendor');
// 取值选项按登记表取（`--version 12.1.0` 与 `--version=12.1.0` 都认；见 lib/args.mjs）。
// 老实现只认等号形式，而它自己的用法注释写的是空格形式 —— 照注释敲会静默用默认版本下载。
const { opt, bare } = parseArgs(process.argv.slice(2), 'fetch-mermaid.mjs');
assertNoBare(bare, 'fetch-mermaid.mjs');
const VERSION = strOpt(opt, 'version', '12.1.0');
const REGISTRY = strOpt(opt, 'registry', 'https://registry.npmjs.org');

const get = (url, depth = 0) =>
  new Promise((resolve, reject) => {
    if (depth > 5) return reject(new Error('重定向过多: ' + url));
    https
      .get(url, { headers: { 'user-agent': 'pi-docx-markdown-skill' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(get(new URL(res.headers.location, url).href, depth + 1));
        }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error(url + ' -> HTTP ' + res.statusCode)); }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      })
      .on('error', (e) => reject(new Error(`${url} 取不到：${e.message}（离线环境请用上面注释里的两个办法之一）`)));
  });

// npm 包是 .tgz（gzip + ustar）。这里自带极简 tar 解析，避免依赖系统 tar 命令与它的路径怪癖。
function untar(buf) {
  const out = new Map();
  let o = 0;
  while (o + 512 <= buf.length) {
    const h = buf.slice(o, o + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.slice(0, 100).toString('utf8').replace(/\0[\s\S]*$/, '');
    const size = parseInt(h.slice(124, 136).toString('ascii').replace(/\0[\s\S]*$/, '').trim(), 8) || 0;
    const type = String.fromCharCode(h[156]);
    const prefix = h.slice(345, 500).toString('utf8').replace(/\0[\s\S]*$/, '');
    o += 512;
    if (type === '0' || type === '\0' || type === '7') out.set((prefix ? prefix + '/' : '') + name, buf.slice(o, o + size));
    o += Math.ceil(size / 512) * 512;
  }
  return out;
}

const meta = JSON.parse((await get(`${REGISTRY}/mermaid/${VERSION}`)).toString('utf8'));
console.log(`mermaid ${meta.version} <- ${meta.dist.tarball}`);
const tgz = await get(meta.dist.tarball);
console.log('下载', tgz.length, '字节');

const files = untar(zlib.gunzipSync(tgz));
const key = [...files.keys()].find((k) => k.endsWith('dist/mermaid.min.js'));
if (!key) { console.error('包里没找到 dist/mermaid.min.js（mermaid 11+ 可能只发 ESM，改用 --version 10.9.1）'); process.exit(1); }

fs.mkdirSync(VENDOR, { recursive: true });
const dest = path.join(VENDOR, 'mermaid.min.js');
fs.writeFileSync(dest, files.get(key));
fs.writeFileSync(path.join(VENDOR, 'VERSION'), `mermaid ${meta.version}\nfile: ${key}\nsource: ${meta.dist.tarball}\n`);
console.log('已放置:', dest, `(${files.get(key).length} 字节)`);
