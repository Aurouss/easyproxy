/** 计算列表可视窗口：让 active 始终落在 [start, end) 内。 */
export function visibleWindow(
  active: number,
  total: number,
  size: number,
): { start: number; end: number } {
  if (total <= 0 || size <= 0) return { start: 0, end: 0 };
  const clamped = Math.min(Math.max(active, 0), total - 1);
  const half = Math.floor(size / 2);
  let start = clamped - half;
  if (start < 0) start = 0;
  const maxStart = Math.max(0, total - size);
  if (start > maxStart) start = maxStart;
  const end = Math.min(total, start + size);
  return { start, end };
}

export interface WindowRow<T> {
  item: T;
  index: number;
  active: boolean;
}

/** 可视窗口内的行（已按窗口裁剪）。 */
export function windowRows<T>(items: T[], active: number, size: number): Array<WindowRow<T>> {
  const { start, end } = visibleWindow(active, items.length, size);
  const out: Array<WindowRow<T>> = [];
  for (let i = start; i < end; i++) {
    out.push({ item: items[i]!, index: i, active: i === active });
  }
  return out;
}
