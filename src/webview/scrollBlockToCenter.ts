/**
 * 把一个块滚到滚动容器的**正中**。
 *
 * 为什么不用 `element.scrollIntoView({block:'center'})`：tiptap 的
 * `focus()` 会在下一帧的 rAF 里再跑一次 `view.scrollIntoView()`，那是「最近
 * 边缘对齐」。它晚于调用方写下的滚动赋值执行，于是落点被拉回视口边缘——点大纲
 * 里靠近文档顶部的章节时，标题停在视口顶端（实测：点第 3 章后标题距宿主顶边
 * 305px，而视口只有 346px 高）。调用方必须同时用
 * `focus(null, { scrollIntoView: false })` 关掉那一次，或者保证本函数在那帧之后
 * 执行；大纲与 `[toc]` 两个入口都选了前者。
 *
 * 位置自己算而不是交给浏览器：与其他几处滚动（打字机模式、源码行回显）保持同一
 * 套口径——`getBoundingClientRect` 的差值直接加进 `scrollTop`。缩放在
 * `.mle-content` 上，rect 与 scrollTop 落在同一坐标系里（见 zoom.ts），所以
 * 这条换算在任意缩放档位下都成立（探针 `reveal-center.mjs` 在 zoom=2 下复核过）。
 *
 * 滚动也走 `scrollTo` 而不是 `scrollIntoView`：后者对**祖先**滚动容器生效，在
 * 源码面板同时打开、外层还有别的可滚区域时，会把浏览器视口也一起滚走。
 */
export function scrollBlockToCenter(
  host: HTMLElement | null | undefined,
  block: Element | null | undefined,
  behavior: ScrollBehavior = 'smooth'
): void {
  if (!block) return;
  // jsdom 与「块还没布局」两种情形都拿不到有意义的 rect：退化成浏览器的
  // `scrollIntoView`（jsdom 里它是 no-op，测试不会因此崩）。
  const rect = block.getBoundingClientRect();
  if (!host || (rect.top === 0 && rect.bottom === 0)) {
    block.scrollIntoView?.({ block: 'center' });
    return;
  }
  scrollToCenterY(host, rect.top + rect.height / 2, behavior);
}

/**
 * 把屏幕上的某个 Y（视口坐标）滚到滚动容器的正中。
 *
 * 查找跳转用它而不是 `scrollBlockToCenter`：命中是一段**行内文字**，`coordsAtPos`
 * 给出的就是它的上下沿，比先找顶层块再取中点准（`nodeDOM` 在内联位置上拿到的是
 * 文字自己的包装节点，见 `undoHighlight.ts` 里那次 192px 的教训）。
 *
 * 之前查找用的是「只在快出屏时才动」的 40px 边距逻辑，命中如果离屏幕边缘还差
 * 一点就完全不滚动——用户报的「有时候屏幕中找不到」就是这个。
 */
export function scrollToCenterY(
  host: HTMLElement | null | undefined,
  y: number,
  behavior: ScrollBehavior = 'smooth'
): void {
  if (!host) return;
  const hostRect = host.getBoundingClientRect();
  if (hostRect.height <= 0) return;
  const top = host.scrollTop + y - (hostRect.top + hostRect.height / 2);
  if (typeof host.scrollTo === 'function') host.scrollTo({ top, behavior });
  else host.scrollTop = top;
}