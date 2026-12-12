// 点选与星号回读：命中判定、按“出画”准备的定位索引、逐星判定与准备记账。
//
// 规则（与题面一致）：
// - 命中按 7×7 方块判定：|dx| ≤ 3 且 |dy| ≤ 3，方块边角也算命中（非圆形）。
// - 重叠处报真正盖在最上面的一颗，即覆盖该点的方块中最大星号（绘制按星号升序）。
// - 点在空白处清除选择（回读 0 / “未选中”）。
// - 从初次出画到末次点选，真正参与逐星命中判定的记录累计 ≤ 250。
// - 每次“出画”（姿态重绘）后的首次点选，为该次出画准备一份按 x 排序的列索引；
//   准备记录量与等待单独记账，不计入逐星判定预算。同一出画内继续点选复用索引。
//   离开姿态再次返回等同新的出画，需重新准备。

import {
  boxSize,
  height,
  projectDots,
  radius,
  width,
  world,
  type Dot,
  type Star,
} from './geometry';

/** 逐星命中判定累计预算（从初次出画到末次点选）。 */
export const JUDGMENT_BUDGET = 250;

export function poseKey(version: string, centre: number, flip: boolean): string {
  return `${version}-${centre}-${Number(flip)}`;
}

interface XEntry {
  x: number;
  y: number;
  id: number;
}

/** 一次“出画”对应一个呈现：姿态 + 已投影星点 + 首次点选时建立的列索引。 */
interface Presentation {
  id: number;
  key: string;
  version: string;
  centre: number;
  flip: boolean;
  dots: Dot[];
  byX: XEntry[] | null;
  prepRecords: number;
  prepMs: number;
  prepared: boolean;
}

export interface PoseSummary {
  key: string;
  label: string;
  /** 该姿态在本轮出现过几次出画。 */
  presentations: number;
  /** 该姿态累计点选次数。 */
  clicks: number;
  /** 每次出画的准备记录量（投影后的可见星点条数）。 */
  prepRecords: number;
  /** 首次点选的准备等待，毫秒（多次出画取平均）。 */
  firstWaitMs: number;
  /** 同一出画内继续点选的平均等待，毫秒。 */
  continueWaitMs: number;
  /** 该姿态累计逐星判定量。 */
  judgments: number;
}

interface PoseAccumulator extends PoseSummary {
  firstCount: number;
  continueCount: number;
}

export interface ClickRecord {
  seq: number;
  presentation: number;
  key: string;
  label: string;
  version: string;
  centre: number;
  flip: boolean;
  x: number;
  y: number;
  /** 是否是该次出画的首次点选（触发准备）。 */
  firstInPose: boolean;
  /** 首次点选的准备记录量（列索引条数），继续点选为 0。 */
  prepRecords: number;
  /** 首次点选的准备等待，毫秒；继续点选为 0。 */
  prepMs: number;
  /** 本次参与逐星命中判定的候选记录数。 */
  judgments: number;
  /** 参与判定的候选星号。 */
  candidateIds: number[];
  /** 回读星号；0 表示空白。 */
  starId: number;
  /** 本次点选从点击到回读的总等待，毫秒。 */
  waitMs: number;
  /** 到目前为止的累计逐星判定量。 */
  cumulative: number;
}

export interface EngineSnapshot {
  records: ClickRecord[];
  selected: number;
  cumulative: number;
  budget: number;
  budgetOk: boolean;
  poses: PoseSummary[];
  presentation: number;
}

/** 二分：第一个 x >= target 的下标。 */
function lowerBoundX(values: XEntry[], target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid].x < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 二分：第一个 x > target 的下标。 */
function upperBoundX(values: XEntry[], target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid].x <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 命中判定：只对列带 [px-3, px+3] 内的候选逐星做方块判定，
 * 返回最大星号（真正盖在最上面的一颗），空白返回 0。
 * 每检查一条候选记录计一次“逐星判定”。
 */
export function pick(
  byX: XEntry[],
  px: number,
  py: number,
): { starId: number; judgments: number; candidateIds: number[] } {
  const from = lowerBoundX(byX, px - radius);
  const to = upperBoundX(byX, px + radius);
  let best = 0;
  const candidateIds: number[] = [];
  for (let i = from; i < to; i += 1) {
    const entry = byX[i];
    candidateIds.push(entry.id);
    if (Math.abs(entry.y - py) <= radius && entry.id > best) best = entry.id;
  }
  return { starId: best, judgments: to - from, candidateIds };
}

export async function loadStars(
  version: string,
  frozen: boolean,
): Promise<Star[]> {
  const response = await fetch(
    `${import.meta.env.BASE_URL}sky/${version}${frozen ? '-frozen' : ''}.json`,
  );
  if (!response.ok) throw new Error('合成星表无法读取');
  if (!frozen) return (await response.json()) as Star[];
  const rows = (await response.json()) as [number, number, number, number][];
  return rows.map(([id, longitude, height, ink]) => ({
    id,
    longitude,
    height,
    ink,
  }));
}

function labelOf(version: string, centre: number, flip: boolean): string {
  return `${version}@${centre}${flip ? '倒' : '正'}`;
}

/**
 * 点选引擎：每次出画开始一个新的呈现；首次点选准备列索引，继续点选复用。
 * 逐星判定与准备严格分开记账，累计量与每姿态的准备/等待都保留供复核。
 */
export class ClickEngine {
  private current: Presentation | null = null;
  private nextId = 0;
  private records: ClickRecord[] = [];
  private cumulative = 0;
  private selected = 0;
  private summaries = new Map<string, PoseAccumulator>();

  reset(): void {
    this.current = null;
    this.nextId = 0;
    this.records = [];
    this.cumulative = 0;
    this.selected = 0;
    this.summaries.clear();
  }

  /**
   * 开始一次“出画”：投影当前姿态并返回可见星点供绘制。
   * 每次姿态重绘都应调用，等同新的呈现；首次点选将为此重新准备。
   */
  present(
    version: string,
    centre: number,
    flip: boolean,
    stars: Star[],
  ): Dot[] {
    const dots = projectDots(stars, centre, flip);
    this.current = {
      id: (this.nextId += 1),
      key: poseKey(version, centre, flip),
      version,
      centre,
      flip,
      dots,
      byX: null,
      prepRecords: 0,
      prepMs: 0,
      prepared: false,
    };
    return dots;
  }

  getSnapshot(): EngineSnapshot {
    return {
      records: [...this.records],
      selected: this.selected,
      cumulative: this.cumulative,
      budget: JUDGMENT_BUDGET,
      budgetOk: this.cumulative <= JUDGMENT_BUDGET,
      poses: [...this.summaries.values()].map(
        ({ firstCount: _f, continueCount: _c, ...summary }) => summary,
      ),
      presentation: this.current?.id ?? 0,
    };
  }

  /** 处理一次点选（零基原生像素坐标）。 */
  click(px: number, py: number): ClickRecord {
    const current = this.current;
    if (!current) throw new Error('尚无出画，无法点选');
    const startedAt = performance.now();

    const first = !current.prepared;
    let prepMs = 0;
    if (first) {
      const prepStart = performance.now();
      // 按 x 排序建列索引；这是点选准备，不计入逐星判定预算。
      current.byX = current.dots
        .map((dot) => ({ x: dot.x, y: dot.y, id: dot.id }))
        .sort((a, b) => a.x - b.x || a.id - b.id);
      current.prepRecords = current.byX.length;
      prepMs = performance.now() - prepStart;
      current.prepMs = prepMs;
      current.prepared = true;
    }

    const { starId, judgments, candidateIds } = pick(
      current.byX!,
      Math.floor(px),
      Math.floor(py),
    );
    this.cumulative += judgments;
    this.selected = starId;
    const waitMs = performance.now() - startedAt;

    const label = labelOf(current.version, current.centre, current.flip);
    const summary: PoseAccumulator =
      this.summaries.get(current.key) ?? {
        key: current.key,
        label,
        presentations: 0,
        clicks: 0,
        prepRecords: current.prepRecords,
        firstWaitMs: 0,
        continueWaitMs: 0,
        judgments: 0,
        firstCount: 0,
        continueCount: 0,
      };
    if (first) {
      summary.presentations += 1;
      summary.prepRecords = current.prepRecords;
      summary.firstWaitMs =
        (summary.firstWaitMs * summary.firstCount + waitMs) /
        (summary.firstCount + 1);
      summary.firstCount += 1;
    } else {
      summary.continueWaitMs =
        (summary.continueWaitMs * summary.continueCount + waitMs) /
        (summary.continueCount + 1);
      summary.continueCount += 1;
    }
    summary.clicks += 1;
    summary.judgments += judgments;
    this.summaries.set(current.key, summary);

    const record: ClickRecord = {
      seq: this.records.length + 1,
      presentation: current.id,
      key: current.key,
      label,
      version: current.version,
      centre: current.centre,
      flip: current.flip,
      x: Math.floor(px),
      y: Math.floor(py),
      firstInPose: first,
      prepRecords: first ? current.prepRecords : 0,
      prepMs: first ? prepMs : 0,
      judgments,
      candidateIds,
      starId,
      waitMs,
      cumulative: this.cumulative,
    };
    this.records.push(record);
    return record;
  }
}

/** 供页面说明与复核脚本引用的常量。 */
export const PICK_RADIUS = radius;
export const CHART = { width, height, boxSize, world };
