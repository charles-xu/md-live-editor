/**
 * 「撤销/重做之后，让用户看见刚才动过哪里」。
 *
 * 用户 2026-12-15 提的：「CTRL+Z 撤销时，能否跳转并高亮对应修改的地方，不然不知道
 * 发生了什么」。撤销会把文档弹回上一个状态，但除了光标位置什么都没留下——在长文档
 * 里，用户既不知道刚才撤掉了什么，也不知道它在哪。
 *
 * 信息从哪来：prosemirror-history 撤销时 dispatch 的是一个普通事务，但它的 step 是
 * **逆 step**，`from`/`to` 就是要被删掉的那一段。不需要自己存快照或做文本 diff。
 *
 * ── 一个必须说清的坐标问题 ───────────────────────────────────────────────
 *
 * 逆 step 的 `from`/`to` 是**撤销前**文档的坐标，指向「这次撤销要抹掉的内容」。
 * 撤销之后那段内容已经不存在了，同一个位置在结果文档里是空的。实测：
 * 在「第一段文字」后插入「，插入了这些字」再撤销，step 是 `{from:10, to:17}`；
 * 撤销后 `doc.textBetween(10, 17)` 得到的是 `"\n第二段文字"`——完全不是要标的东西。
 *
 * 所以高亮不能直接照抄 `from`/`to`。真正想指出的是「改动发生在哪儿」，而撤销后
 * 那里只剩一个**落点**：`mapping.map(from)`。范围就取这个落点前后的内容
 * （见 `undoHighlightRange`），既能标出位置，又不会标到相邻的段落上。
 *
 * 复用查找高亮的装饰器（`searchHighlight.ts`），原因和那里一样：高亮必须**不进
 * Markdown、不进撤销栈**，否则撤销一次就多出一层历史，Ctrl+Z 越按越乱。装饰器天然
 * 满足，且打字时随 step map 自动重定位。
 */

export interface UndoChange {
  /** 撤销/重做后，改动所在的位置区间（可以直接画在结果文档上）。 */
  from: number;
  to: number;
}

/** 历史事务里读出来的「被改动的位置」与「改动有多长」。 */
interface RawChange {
  /** 结果文档里的落点（`mapping.map` 之后）。 */
  anchor: number;
  /** 被删掉/插入的内容长度，用来决定高亮往哪边扩。 */
  replacedSize: number;
}

/**
 * 从一个历史事务里取出「它改了哪一段」。
 *
 * 只认 step 自带的 `from`/`to`：`ReplaceStep` 与 `ReplaceAroundStep` 都有，
 * `AddMarkStep`/`RemoveMarkStep` 也有（格式改动同样值得指出来）。多个 step 取并集，
 * 因为一次撤销可能同时撤销几个相邻的编辑。
 */
export function undoChangeFromTransaction(transaction: {
  doc: { content: { size: number } };
  steps: ReadonlyArray<object>;
  mapping?: { map: (pos: number, assoc?: number) => number };
}): UndoChange | null {
  let from = Number.POSITIVE_INFINITY;
  let to = -1;
  let replacedSize = 0;
  for (const raw of transaction.steps) {
    const step = raw as {
      from?: unknown;
      to?: unknown;
      slice?: { size?: unknown };
    };
    const start = step.from;
    const end = step.to;
    if (typeof start !== 'number' || typeof end !== 'number') continue;
    from = Math.min(from, start);
    to = Math.max(to, end);
    const size = step.slice?.size;
    if (typeof size === 'number') replacedSize = Math.max(replacedSize, size);
  }
  if (!Number.isFinite(from) || to < 0) return null;
  const size = transaction.doc.content.size;
  // `to` here is the end of the range that the undo removed (in the pre-undo
  // document). Map both ends forward so the anchor is a valid position in the
  // RESULT document.
  const anchor = transaction.mapping
    ? transaction.mapping.map(from, -1)
    : Math.min(from, size);
  return undoHighlightRange({ anchor, replacedSize }, size);
}

/**
 * 把「落点 + 被替换长度」换算成结果文档里可以画高亮的区间。
 *
 * 撤销把 `replacedSize` 个字符从 `anchor` 处抹掉了，所以那里现在什么都没有。要让人
 * 看见「就是这儿」，只能标出落点附近**仍然存在**的内容：
 *   - 优先取落点前面的 `replacedSize` 个字符（撤销删掉的内容左边那段，通常就是
 *     刚才编辑过的地方）；
 *   - 落点贴着文档开头时改取后面的（例如撤销的是文首的删除）。
 *
 * 一个字符都不剩（空文档）时返回 null：没有东西可标，画个空装饰只会让人更困惑。
 * 越界一律夹回文档内——另一个视图先动过文档时可能发生。
 */
function undoHighlightRange(change: RawChange, docSize: number): UndoChange | null {
  const width = Math.max(1, Math.min(change.replacedSize || 1, 40));
  let from = Math.max(1, Math.min(change.anchor, docSize));
  let to = from;
  // 先往左扩，再往右补，合计不超过 width。
  const left = Math.min(width, from - 1);
  from -= left;
  const right = Math.min(width - left, Math.max(0, docSize - to));
  to += right;
  if (to <= from) return null;
  return { from, to };
}

/**
 * 滚动目标：改动所在顶层节点的起始位置。
 *
 * 为什么不直接对改动位置调 `scrollIntoView`：ProseMirror 对位置的滚动是「最近边缘
 * 对齐」，与大纲点击踩过的是同一个坑（见 `scrollBlockToCenter`）。只有把整个块取出来
 * 居中，用户才真的看得见。
 *
 * 为什么不能直接用 `nodeDOM(change.from)`：在内联位置（段落中间某个字）上拿到的
 * 是那段文字自己的包装节点，不是段落——实测拿它居中会偏 192px。
 */
export function blockPosAt(
  doc: {
    resolve: (pos: number) => { depth: number; before: (depth: number) => number };
  },
  pos: number
): number {
  const $pos = doc.resolve(pos);
  return $pos.depth >= 1 ? $pos.before(1) : pos;
}