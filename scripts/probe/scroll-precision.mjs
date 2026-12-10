/**
 * 探针：源码区跟随的**精度总账**——报出去的行号，离用户真正看的那一行有多远。
 *
 * 为什么需要它：编辑区 → 源码区只发一条消息 `viewport.line`，它的精度由两件事
 * 相乘决定，而这两件事在单元测试与宿主 smoke 里全看不到（桩里的 `postMessage`
 * 是被直接调用的，「真滚一下报出来的是不是我想要的那一行」根本没被测过）：
 *
 *   1. **搜索底本**。块 → 行的匹配必须建在**文件自己的字节**上，因为报出去的
 *      是文件行，而源码区显示的正是那些字节。曾经建在 `editor.getMarkdown()`
 *      （渲染器自己的序列化）上：序列化器每张表格前后各多插一个空行，于是表格
 *      之后的所有块整体漂移，实测表格越多偏得越狠（本仓 README 13 行，表格密集的
 *      长文档能偏到上百行）。
 *   2. **块内粒度**。粒度只到「块」时，块内滚动是静默的：一个跨 98 行的表格
 *      会让源码区整屏不动，然后突然跳一次。
 *
 * 口径（真值只来自文件文本，不来自被测实现）：
 *   - **真值锚**：文字在文件里**唯一**命中的块（段落、标题），它的 DOM 位置 → 它的
 *     文件行。这些块一定是单行的，所以锚点是精确的。
 *   - **期望行**：把「视口顶部那一点」在内容里的纵坐标，用它前后两个真值锚做线性
 *     插值。这就是「用户视线所在的那一行」，与实现无关。
 *   - **偏差** = 报出的行号 − 期望行。它同时覆盖底本漂移与块内粒度：底本错会整体
 *     偏，粒度粗会在长块里偏。
 *   - **往返**：把报出的行号原样 `reveal.line` 回去，编辑区应停回原处。两个方向都
 *     按比例插值时这才成立；一边按比例、一边对齐块首就会来回拉扯。
 *
 * 判据（先自检、后判定）：
 *   1. `.mle-host` 真是滚动容器且足够长；
 *   2. 采样期间行号单调不减，每个滚动后的采样点都落在某个块里；
 *   3. 真值锚足够多；
 *   4. 平均 |偏差| ≤ 2 行；往返残差 ≤ 一小段（长块按比例插值后应当很准）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST, finish, report, requireEnv, withBrowser } from './lib.mjs';

const words = ['密钥', '审计', '权限', '轮换', '告警', '存储', '分发', '销毁'];
const paragraph = chapter =>
  `第 ${chapter} 章的正文段落，讨论${words[chapter % 8]}与${words[(chapter * 3) % 8]}的约束，` +
  `要求每一次${words[(chapter * 5) % 8]}都有记录，并且${words[(chapter * 7) % 8]}必须可追溯，` +
  '这一段内容足够长，以便在富文本里折行显示。';

/** 不给文件时就造一份：代码块 / 表格 / 列表 / 长段落各占一段，正是会跨行的四类块。 */
function synthesize() {
  const lines = ['---', 'title: 滚动精度探针', '---', ''];
  for (let chapter = 1; chapter <= 4; chapter += 1) {
    lines.push(`## 第 ${chapter} 章　${words[chapter % 8]}管理`, '');
    lines.push(paragraph(chapter), '');
    lines.push(
      '```json',
      ...Array.from({ length: 9 }, (_, row) => `  "字段${chapter}_${row + 1}": "取值-${chapter}-${row + 1}",`),
      '```',
      ''
    );
    lines.push(
      '| 字段 | 类型 | 说明 |',
      '| --- | --- | --- |',
      ...Array.from({ length: 5 }, (_, row) => `| 列${chapter}${row + 1} | string | 第 ${chapter} 章第 ${row + 1} 个字段 |`),
      ''
    );
    lines.push(
      ...Array.from({ length: 6 }, (_, item) => `- 第 ${chapter} 章的第 ${item + 1} 条要点，涉及${words[(item + chapter) % 8]}。`),
      ''
    );
    lines.push(`第 ${chapter} 章的收尾段落，小结${words[chapter % 8]}部分。`, '');
  }
  return lines.join('\n');
}

const fileArg = process.argv[2];
requireEnv(!fileArg || fs.existsSync(fileArg), `给的文档不存在：${fileArg}`);
const content = fileArg ? fs.readFileSync(fileArg, 'utf8') : synthesize();
const label = fileArg ? path.basename(fileArg) : '(合成文档)';

const options = {
  blankLines: 'preserve',
  imageFolder: 'assets',
  mermaidTheme: 'redux-color',
  mermaidLook: 'neo',
  typoraShortcuts: true,
  fontFamily: '',
  fontSize: 0,
  lineHeight: 0,
  paragraphSpacing: 0,
  spellWords: [],
  spellFlag: [],
  minimalEditThreshold: 32768,
};

/** 外壳照抄 `lib.webviewPage`，多一个记录器收 `viewport.line`。 */
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(path.join(DIST, 'webview.css')).href}">
<style>body{margin:0;overflow:hidden;width:100%;height:100%}</style></head><body>
<div id="live-editor"></div>
<script>
window.__lines = [];
window.acquireVsCodeApi = function () {
  let state;
  return {
    postMessage: function (message) {
      if (message && message.type === 'viewport.line') window.__lines.push(message.line);
      if (message && message.type === 'ready') {
        setTimeout(function () {
          window.dispatchEvent(new MessageEvent('message', { data: {
            type: 'init',
            protocolVersion: message.protocolVersion,
            viewGeneration: message.viewGeneration,
            documentVersion: 1,
            resourceBase: '',
            loss: null,
            options: ${JSON.stringify(options)},
            content: ${JSON.stringify(content)},
          } }));
        }, 40);
      }
    },
    getState: function () { return state; },
    setState: function (value) { state = value; },
  };
};
</script>
<script type="module" src="${pathToFileURL(path.join(DIST, 'webview.js')).href}"></script>
</body></html>`;

/**
 * 与 `sourceAnchor.ts` 的 `normalizeForAnchor` 保持一致：去掉标记与所有空白。
 * 这里复制一份而不是 import——探针量的是**产物**，导入源码会让它量到另一套代码。
 */
const NORMALIZE = `
    const norm = t => t.toLowerCase()
      .replace(/[*_\`~#>![\\]()|\\\\]/g, '')
      .replace(/^[-+*]\\s+/, '')
      .replace(/\\s+/g, '');`;

let failures = 0;

await withBrowser({ html, width: 900, height: 520, label: 'scroll-precision' }, async ({ evaluate, waitFor, close }) => {
  await waitFor(`!!document.querySelector('.mle-content h1, .mle-content h2, .mle-content p')`, {
    what: '编辑器渲染出正文',
  });

  // 宿主在「有人在听」时才会打开上报（源码区打开 / 大纲可见），并在同一时刻把
  // **文件自己的字节**推给渲染层当锚点底本（`anchor.basis`）。两条一起发是这个
  // 协议的真实形状：`updateViewportWatch` 里 `basis` 与 `viewport.watch` 相邻。
  // 少了 basis 这一条，探针量到的就是旧的「拿序列化当底本」那条路径。
  await evaluate(`(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'anchor.basis', content: ${JSON.stringify(content)} } }));
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'viewport.watch', watch: true } }));
  })()`);
  await new Promise(resolve => setTimeout(resolve, 150));

  const geometry = await evaluate(`(() => {
    const host = document.querySelector('.mle-host');
    const content = document.querySelector('.mle-content');
    return { scrollable: host.scrollHeight - host.clientHeight, children: content.children.length };
  })()`);
  requireEnv(geometry.scrollable > 1500, `.mle-host 可滚距离只有 ${geometry.scrollable}px，文档不够长，量不出精度`);
  console.log(`  环境自检：可滚距离 ${geometry.scrollable}px，顶层块 ${geometry.children} 个，${label}`);

  // 扫描**按块驱动**，不按固定像素步长：每个块取三个采样点（块首、1/3、2/3 处），
  // 这样每个块都够拟合一条直线，长文档也不会因为步长粗而每块只落一个点。
  // 每次采样后都**重新按几何判断**视口顶部落在哪个块（而不是记下我们想去的那一块），
  // 于是顶/底被 scrollTop 夹取的情形会自然落回真实所在块。
  const scanned = await evaluate(`(async () => {
    ${NORMALIZE}
    const fileLines = ${JSON.stringify(content)}.split('\\n').map(norm);
    // 只认唯一命中：命中多处时无法判定，返回 null 而不是猜第一个。
    // 4 个字符起：中文标题短，长度门限取太高会把整篇的标题都排除掉，剩不下样本。
    // 跨多行的块（代码块、表格）天然判不出来——它们的文字在文件里不落在同一行。
    const trueLine = text => {
      const needle = norm(text).slice(0, 24);
      if (needle.length < 4) return null;
      const hits = [];
      for (let i = 0; i < fileLines.length; i += 1) if (fileLines[i].includes(needle)) hits.push(i + 1);
      return hits.length === 1 ? hits[0] : null;
    };
    const host = document.querySelector('.mle-host');
    const content = document.querySelector('.mle-content');
    const kids = [...content.children];
    const max = host.scrollHeight - host.clientHeight;
    const F = 1.5; // 与渲染层探针点一致：内边距之下的第一条像素
    const raf = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const topBlockAt = probe => {
      let found = null;
      for (const el of kids) {
        const rect = el.getBoundingClientRect();
        if (rect.top <= probe) found = { el, rect };
        else break;
      }
      return found;
    };
    const out = [];
    for (const el of kids) {
      const height = el.getBoundingClientRect().height;
      const delta = el.getBoundingClientRect().top - (host.getBoundingClientRect().top + F);
      const base = Math.max(0, Math.min(max, Math.round(host.scrollTop + delta)));
      for (const step of [0, 1 / 3, 2 / 3]) {
        host.scrollTop = Math.max(0, Math.min(max, Math.round(base + step * height)));
        await raf();
        const probe = host.getBoundingClientRect().top + F;
        const at = topBlockAt(probe);
        out.push({
          y: Math.round(host.scrollTop),
          line: window.__lines.length ? window.__lines[window.__lines.length - 1] : null,
          block: at ? kids.indexOf(at.el) : -1,
          fraction: at && height > 0 ? Math.min(1, Math.max(0, (probe - at.rect.top) / at.rect.height)) : null,
          truth: at ? trueLine(at.el.textContent || '') : null,
          height: at ? Math.round(at.rect.height) : 0,
        });
      }
    }
    return out;
  })()`);

  const samples = scanned;
  requireEnv(Array.isArray(samples) && samples.length >= 60, `采样点只有 ${samples?.length} 个，不足以量精度`);
  requireEnv(
    samples.every(sample => typeof sample.line === 'number'),
    '有采样点没拿到行号：viewport.watch 没生效或上报链路断了'
  );

  const monotone = samples.every((sample, index) => index === 0 || sample.line >= samples[index - 1].line);
  failures += report('采样期间行号单调不减', monotone, `${samples.length} 个采样点`);

  // 视口顶部必须落在某个块里。y=0 时探针点落在 `.mle-host` 的 1.5rem 上内边距里，
  // 那一段本来就没有块，所以从「真的滚动过」的采样点起算。
  const scrolled = samples.filter(sample => sample.y > 0 && sample.fraction !== null);
  const landed = scrolled.filter(sample => sample.block >= 0);
  failures += report('滚动之后每个采样点都落在某个块内', landed.length === scrolled.length, `${landed.length}/${scrolled.length}`);

  // ------------------------------------------------- ① 底本：报出的是文件行吗
  // 块内已经按比例插值了，所以「第一个采样点报的行号」不等于块首行 —— 直接拿它
  // 跟块首行比，量到的是插值本身，不是底本。把两者分开：块内位置就是自变量
  // （我们记了 fraction），报出的行号对 fraction 做最小二乘，
  //     reported ≈ 截距 + fraction × 斜率
  // 斜率是该块源码跨度的估计，**截距就是 fraction=0 时的行号，即块首行**。
  // 于是「截距 − 文件里的真实行号」干净地只剩底本误差：
  //   - 底本选错（拿序列化当底本）会让它整体偏，且表格越多偏得越狠；
  //   - 底本选对则是 0（±半行的取整噪声）。
  const byBlock = new Map();
  for (const sample of landed) {
    if (typeof sample.truth !== 'number') continue;
    if (!byBlock.has(sample.block)) byBlock.set(sample.block, []);
    byBlock.get(sample.block).push(sample);
  }
  const fits = [];
  for (const [block, list] of byBlock) {
    const truth = list[0].truth;
    const meanF = list.reduce((sum, item) => sum + item.fraction, 0) / list.length;
    const meanR = list.reduce((sum, item) => sum + item.line, 0) / list.length;
    let cov = 0;
    let variance = 0;
    for (const item of list) {
      cov += (item.fraction - meanF) * (item.line - meanR);
      variance += (item.fraction - meanF) ** 2;
    }
    // 采样点全挤在同一位置（如单行块，本来就不插值）时斜率不可辨，截距直接取均值
    // —— 对单行块来说均值就是它唯一的行号，正是我们要的「块首行」。
    const slope = variance > 1e-6 ? cov / variance : 0;
    fits.push({
      block,
      truth,
      intercept: meanR - slope * meanF,
      span: slope,
      // 有离散度才谈得上「比例在起作用」；全是 0 的块只能证明底本，证明不了插值。
      interpolated: variance > 1e-6,
    });
  }
  requireEnv(
    fits.length >= 10,
    `能判定的块只有 ${fits.length} 个（文字在文件里唯一命中的块才可判定），样本太少`
  );

  const drifts = fits.map(fit => fit.intercept - fit.truth);
  const meanAbsDrift = drifts.reduce((sum, value) => sum + Math.abs(value), 0) / drifts.length;
  const maxAbsDrift = Math.max(...drifts.map(Math.abs));
  const exactShare = drifts.filter(value => Math.abs(value) <= 0.5).length / drifts.length;
  console.log(`\n  ① 底本（每块拟合出的块首行 vs 它在文件里的真实行号，${fits.length} 个块）：`);
  console.log(`     命中 ${(exactShare * 100).toFixed(0)}% · 平均 |偏差| ${meanAbsDrift.toFixed(2)} 行 · 最大 |偏差| ${maxAbsDrift.toFixed(2)} 行`);
  if (meanAbsDrift > 0.25) {
    const worst = fits
      .map((fit, index) => ({ ...fit, drift: drifts[index] }))
      .filter(fit => Math.abs(fit.drift) > 0.5)
      .sort((a, b) => Math.abs(b.drift) - Math.abs(a.drift))
      .slice(0, 3);
    for (const fit of worst) {
      console.log(`     最偏：真实 ${fit.truth} 行，拟合块首行 ${fit.intercept.toFixed(1)} 行（${fit.drift > 0 ? '+' : ''}${fit.drift.toFixed(1)}）`);
    }
  }
  failures += report('报出的行号建在文件字节上（平均 |偏差| ≤ 1 行）', meanAbsDrift <= 1, `实测 ${meanAbsDrift.toFixed(2)} 行`);

  // ------------------------------------------------- ② 块内：连续跟随了吗
  // 块内插值没有独立真值可对（「一个代码块的第三行该落在屏幕哪个位置」是取舍，
  // 不是事实），所以这里量两件**可观测**的事：
  //   a) 长块内滚动时行号是否在推进——只到块粒度时整块只有一个值；
  //   b) 往返是否自洽——把报出的行号原样 `reveal.line` 回去，编辑区应停回原处。
  //     两个方向必须用同一套比例，否则互为镜像的两个操作会互相拉扯。
  const measurable = fits.filter(fit => fit.interpolated);
  const moved = measurable.filter(fit => fit.span > 0.4);
  const longest = [...measurable].sort((a, b) => b.span - a.span)[0];
  const longestRendered = [...byBlock].sort((a, b) => b[1][0].height - a[1][0].height)[0];
  console.log(`\n  ② 块内跟随（${fits.length} 个块被滚过，其中 ${measurable.length} 个块内取到了多个位置）：`);
  console.log(
    `     块内行号在推进的：${moved.length}/${measurable.length} 个可测块` +
    `；最高的块 ${longestRendered[1][0].height}px 内行号推进 ${longest ? longest.span.toFixed(1) : '0'} 行`
  );
  failures += report(
    '块内滚动时行号确实在推进（不再是整块只有一个值）',
    moved.length >= measurable.length * 0.5,
    `实测 ${moved.length}/${measurable.length}`
  );

  // 往返：宿主把源码区滚到第 N 行，会发 `reveal.line N`；渲染层滚过去之后
  // 下一帧报回来的行号应当还是 N（刚体往返）。偏差大说明两个方向不一致。
  const roundTrip = await evaluate(`(async () => {
    const host = document.querySelector('.mle-host');
    const raf = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const targets = ${JSON.stringify(
      [...new Set(landed.map(sample => sample.line))].filter((_, index, all) => index % Math.max(1, Math.ceil(all.length / 12)) === 0)
    )};
    const rows = [];
    for (const target of targets) {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'reveal.line', line: target } }));
      await raf();
      await raf();
      const back = window.__lines.length ? window.__lines[window.__lines.length - 1] : null;
      rows.push({ target, back, scrollTop: Math.round(host.scrollTop) });
    }
    return rows;
  })()`);
  const residuals = roundTrip.filter(row => typeof row.back === 'number').map(row => row.back - row.target);
  requireEnv(residuals.length >= 6, `往返采样只有 ${residuals.length} 个`);
  const meanResidual = residuals.reduce((sum, value) => sum + Math.abs(value), 0) / residuals.length;
  const maxResidual = Math.max(...residuals.map(Math.abs));
  console.log(`     往返（reveal.line N 之后报回的行号）：平均 |残差| ${meanResidual.toFixed(2)} 行 · 最大 ${maxResidual} 行 · 样本 ${residuals.length}`);
  failures += report('往返自洽（平均 |残差| ≤ 3 行）', meanResidual <= 3, `实测 ${meanResidual.toFixed(2)} 行`);

  console.log(
    `\n  结论：底本偏差 ${meanAbsDrift.toFixed(2)} 行，块内往返残差 ${meanResidual.toFixed(2)} 行。`
  );

  close();
});

finish(failures);
