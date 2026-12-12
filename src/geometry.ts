// 单幕星图几何：环上经度、7×7 方块、投影与配色。
// 所有坐标均为零基原生像素；画布恒为 240×120，页面按 2 倍放大展示。

export const width = 240;
export const height = 120;
export const world = 1440; // 360 度 × 每度 4 列
export const radius = 3; // 方块半边长，7 = 2*3+1
export const boxSize = radius * 2 + 1;

export type Star = { id: number; longitude: number; height: number; ink: number };
export type Dot = { id: number; x: number; y: number; ink: number };
export type Point = [number, number];

export const daySky = '#0b1328';
export const ink = ['#64e5e0', '#f8b640'] as const;

/** 环上最短有向差，结果落在 [-720, 720)。 */
export function wrapDelta(delta: number): number {
  return (((delta + world + world / 2) % world) + world) % world - world / 2;
}

/**
 * 把星表投影到单幕坐标。
 * - 经度先取环上最短差，因此 354 度附近能正确看到跨 0 度的星（不再丢相邻星）。
 * - 方块只要有一部分落在幕布内就保留：中心 x ∈ [-3, 242]；绘制时由画布边界裁切。
 * - 倒装是整幅 240×120 画面的 180 度旋转：x → 239−x，y → 119−y，星号不变。
 * - 返回按星号升序排列，较大的星号后画，自然盖在较小的之上。
 */
export function projectDots(
  stars: Star[],
  centre: number,
  flip: boolean,
): Dot[] {
  const origin = centre * 4;
  const dots: Dot[] = [];
  for (const star of stars) {
    const baseX = wrapDelta(star.longitude - origin) + width / 2;
    if (baseX < -radius || baseX > width - 1 + radius) continue;
    const x = flip ? width - 1 - baseX : baseX;
    const y = flip ? height - 1 - star.height : star.height;
    dots.push({ id: star.id, x, y, ink: star.ink });
  }
  dots.sort((a, b) => a.id - b.id);
  return dots;
}

export function paint(ctx: CanvasRenderingContext2D, dots: Dot[]): void {
  ctx.fillStyle = daySky;
  ctx.fillRect(0, 0, width, height);
  for (const dot of dots) {
    ctx.fillStyle = ink[dot.ink];
    ctx.fillRect(dot.x - radius, dot.y - radius, boxSize, boxSize);
  }
}
