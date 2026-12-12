// 双幕星图的统一几何定义：环上经度、幕布尺寸、7×7 方块与配色。
// 所有模块只使用这里的常量，避免出现散落的魔法数字。

export const SCREEN_WIDTH = 240; // 单幕原生像素宽
export const SCREEN_HEIGHT = 120; // 单幕原生像素高
export const COMBINED_WIDTH = SCREEN_WIDTH * 2; // 合并画面 480 列
export const WORLD = 1440; // 360 度 × 每度 4 列
export const HALF_WORLD = WORLD / 2;
export const COLUMNS_PER_DEGREE = 4;
export const BOX_RADIUS = 3; // 方块半边长，7 = 2*3+1
export const BOX_SIZE = BOX_RADIUS * 2 + 1;

export const DAY_SKY = '#0b1328';
export const INK = ['#64e5e0', '#f8b640'] as const;

export interface Star {
  id: number;
  longitude: number; // 环上列坐标，0..1439
  height: number; // 幕布上的 y 坐标，0..119
  ink: 0 | 1;
  note?: string;
}

/** 环上最短有向差，结果落在 [-720, 720)。 */
export function wrapDelta(dx: number): number {
  return (((dx + WORLD + HALF_WORLD) % WORLD) + WORLD) % WORLD - HALF_WORLD;
}

/** 非负取模。 */
export function mod(value: number): number {
  return ((value % WORLD) + WORLD) % WORLD;
}

/**
 * 星点中心相对投影中心的列差 delta 落在 [lo, hi] 时，
 * 其 7×7 方块与对应幕布存在交集。
 * 左幕 localX = delta + 240，方块 [delta+237, delta+243] 与 [0,239] 相交：delta ∈ [-243, 2]
 * 右幕 localX = delta，        方块 [delta-3, delta+3]     与 [0,239] 相交：delta ∈ [-3, 242]
 */
export const LEFT_DELTA: readonly [number, number] = [
  -SCREEN_WIDTH - BOX_RADIUS,
  BOX_RADIUS - 1,
];
export const RIGHT_DELTA: readonly [number, number] = [
  -BOX_RADIUS,
  SCREEN_WIDTH + BOX_RADIUS - 1,
];
