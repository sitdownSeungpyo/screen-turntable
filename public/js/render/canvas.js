// Small canvas text helpers shared by the render modules.

/** Text fitted to maxW with an ellipsis. */
export function fitText(g, text, maxW) {
  if (g.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (g.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + '…';
}

export const SANS = '"Ubuntu Sans", "Noto Sans CJK KR", "Noto Sans KR", system-ui, sans-serif';
