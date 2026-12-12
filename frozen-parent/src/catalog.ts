// 星表装载与“首次出画前”的索引组织。
// 组织量（排序建索引的记录数）与逐帧投影判断量分开记账，互不混入。

import { mod, WORLD, type Star } from './geometry';

export interface CatalogIndex {
  edition: 'A' | 'B';
  /** 按经度排序的星表，经度相同时按编号升序。 */
  byLongitude: Star[];
  /** 与 byLongitude 平行的经度数组，供二分定位。 */
  longitudes: number[];
  /** 首次出画前组织进索引的记录量（等于该版星表条数）。 */
  organizeRecords: number;
  /** 组织阶段耗时（含 fetch 等待），毫秒。 */
  organizeMs: number;
}

export async function loadCatalog(edition: 'A' | 'B'): Promise<Star[]> {
  const response = await fetch(`${import.meta.env.BASE_URL}sky/${edition}.json`);
  if (!response.ok) {
    throw new Error(`星表 ${edition} 无法读取：${response.status}`);
  }
  return (await response.json()) as Star[];
}

/** 二分：第一个 >= target 的下标。 */
export function lowerBound(values: number[], target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 二分：第一个 > target 的下标。 */
export function upperBound(values: number[], target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export async function buildCatalogIndex(
  edition: 'A' | 'B',
): Promise<CatalogIndex> {
  const startedAt = performance.now();
  const rows = await loadCatalog(edition);
  const byLongitude = [...rows].sort(
    (a, b) => a.longitude - b.longitude || a.id - b.id,
  );
  const longitudes = byLongitude.map((star) => star.longitude);
  return {
    edition,
    byLongitude,
    longitudes,
    organizeRecords: rows.length,
    organizeMs: performance.now() - startedAt,
  };
}

/**
 * 按 delta 区间 [lo, hi] 从经度索引中切出候选星。
 * 环上区间可能跨过 0 度，拆成至多两段普通区间处理。
 * 每切出一条星记录就计一次投影判断（同一星在左右幕各判断一次，照计）。
 */
export function selectCandidates(
  index: CatalogIndex,
  origin: number,
  lo: number,
  hi: number,
): { stars: Star[]; judgments: number } {
  const spanStart = mod(origin + lo);
  const spanEnd = mod(origin + hi);
  const spans: Array<readonly [number, number]> =
    spanStart <= spanEnd
      ? [[spanStart, spanEnd]]
      : [
          [spanStart, WORLD - 1],
          [0, spanEnd],
        ];

  const stars: Star[] = [];
  let judgments = 0;
  for (const [from, to] of spans) {
    const first = lowerBound(index.longitudes, from);
    const last = upperBound(index.longitudes, to);
    for (let k = first; k < last; k += 1) {
      judgments += 1;
      stars.push(index.byLongitude[k]);
    }
  }
  return { stars, judgments };
}
