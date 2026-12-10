// build-spell.mjs — 把公共英文词表预处理成打进 webview bundle 的紧凑格式。
//
// 为什么需要这一步：webview 的 CSP 是 `default-src 'none'`，没有 connect-src，
// 词表不可能运行时 fetch，只能打进 bundle。
//
// ⚠️ 长度边界的历史教训：这里曾经是 /^[a-z]{3,12}$/，两侧都错，而且错得极隐蔽
// ——它不报错、不警告，只是让普通英文里 34% 的词被标红：
//
//   下界 {3}  丢掉全部 2 字母词：is of it we as if to in on at be by do go he
//             me my no or so up us an am —— 日常英文里每 6 个词就有一个是这级别。
//   上界 {12} 丢掉全部 13+ 字母词：documentation implementation configuration
//             international understanding communication responsibility … 共 33256 个。
//
// 实测一句普通英文 29 个 token 里 10 个被标红。所以现在**只设下界 2**，不设上界：
// 全量保留只比砍到 12 字母多 0.57MB（webview bundle 约 16MB），换来零人为边界。
// 21+ 的怪物词（acetylcholinesterases、dendrochronologically 等 119 个）也一并
// 保留——它们只占 0.1MB，但砍掉就要再引入一条边界，而这种边界正是上面那个 bug
// 的来源。规则统一比省 0.1MB 重要。
//
// 输出：resources/spell/words.min.json
//   { letter: [word...], ... }  —— 单词全小写、去重、含词形变形、按首字母分组。
//   加载方 new Set([...list]) 查表，O(1)。
//
// 用法：node scripts/build-spell.mjs [<源 words.txt>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'resources', 'spell', 'words.min.json');

/** Only pure-lowercase Latin words, at least 2 letters. No upper bound. */
export const WORD_FILTER = /^[a-z]{2,}$/;

const args = process.argv.slice(2);
const src = args[0] || path.join(ROOT, 'resources', 'spell', 'en-words.txt');

if (!fs.existsSync(src)) {
  console.error('缺词表源文件：' + src + '\n先放置公共域英文词表（sindresorhus/word-list 的 words.txt）。');
  process.exit(2);
}

const words = [...new Set(
  fs.readFileSync(src, 'utf8')
    .split(/\r?\n/)
    .map(w => w.trim().toLowerCase())
    .filter(w => WORD_FILTER.test(w))
)];


const grouped = {};
for (const w of words) {
  const key = w[0];
  (grouped[key] ??= []).push(w);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const json = JSON.stringify(grouped);
// 内容一致时跳过：否则每次 build 都覆写 min.json，mtime 抖动会让依赖它的
// 产物（webview bundle）每次都失效重建。
if (fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8') === json) {
  console.log(`spell 词表无变化：${OUT}`);
  console.log(`  ${Object.values(grouped).reduce((n, l) => n + l.length, 0)} 词（已是最新）`);
} else {
  fs.writeFileSync(OUT, json, 'utf8');
  const total = Object.values(grouped).reduce((n, list) => n + list.length, 0);
  console.log(`spell 词表已生成：${OUT}`);
  console.log(`  ${total} 词，${(fs.statSync(OUT).size / 1e6).toFixed(2)} MB（全量词形）`);
}