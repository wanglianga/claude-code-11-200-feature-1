// 投影与绘制：一次出画 = 左右两块幕布各自从经度索引取候选、按编号升序绘制。
// 投影判断计数（候选记录数）与索引组织量严格分开记账。

import {
  BOX_RADIUS,
  BOX_SIZE,
  COMBINED_WIDTH,
  COLUMNS_PER_DEGREE,
  DAY_SKY,
  INK,
  LEFT_DELTA,
  RIGHT_DELTA,
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  wrapDelta,
  type Star,
} from './geometry';
import {
  buildCatalogIndex,
  selectCandidates,
  type CatalogIndex,
} from './catalog';

export type Edition = 'A' | 'B';
export type Side = 'left' | 'right';

/** 全流程允许的投影判断累计上限（第一幅至最后一幅）。 */
export const JUDGMENT_BUDGET = 5000;

export interface ScreenStat {
  side: Side;
  /** 该幕本帧实际参与投影判断的星记录数（重复参与照计）。 */
  judgments: number;
  /** 该幕本帧实际落笔画出的方块数。 */
  drawn: number;
  /** 该幕从取候选到绘制完成的等待，毫秒。 */
  waitMs: number;
}

export interface FrameRecord {
  seq: number;
  edition: Edition;
  centre: number;
  left: ScreenStat;
  right: ScreenStat;
  /** 两幕合计投影判断数。 */
  frameJudgments: number;
  /** 从第一幅累计到本幅的投影判断数。 */
  cumulativeJudgments: number;
  /** 同时在左右幕各画出一部分的星编号（跨接缝星）。 */
  seamIds: number[];
  /** 本帧从发起到两块幕布均出画的总等待，毫秒。 */
  totalWaitMs: number;
}

export interface OrganizeStat {
  edition: Edition;
  /** 首次出画前组织进索引的记录量。 */
  records: number;
  /** 组织（含星表装载等待）耗时，毫秒。 */
  elapsedMs: number;
}

interface PaintResult {
  stat: ScreenStat;
  drawnIds: number[];
}

function paintScreen(
  ctx: CanvasRenderingContext2D,
  index: CatalogIndex,
  centre: number,
  side: Side,
): PaintResult {
  const startedAt = performance.now();
  const span = side === 'left' ? LEFT_DELTA : RIGHT_DELTA;
  const { stars, judgments } = selectCandidates(
    index,
    centre * COLUMNS_PER_DEGREE,
    span[0],
    span[1],
  );

  // 编号大的星后画，盖住编号小的星。
  const ordered = [...stars].sort((a, b) => a.id - b.id);

  ctx.fillStyle = DAY_SKY;
  ctx.fillRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);

  const origin = centre * COLUMNS_PER_DEGREE;
  for (const star of ordered) {
    const delta = wrapDelta(star.longitude - origin);
    const combinedX = delta + COMBINED_WIDTH / 2;
    const localX = side === 'left' ? combinedX : combinedX - SCREEN_WIDTH;
    ctx.fillStyle = INK[star.ink];
    // 画布会自动按幕布边界裁切，越界部分只画可见范围。
    ctx.fillRect(
      Math.round(localX) - BOX_RADIUS,
      star.height - BOX_RADIUS,
      BOX_SIZE,
      BOX_SIZE,
    );
  }

  return {
    stat: {
      side,
      judgments,
      drawn: ordered.length,
      waitMs: performance.now() - startedAt,
    },
    drawnIds: ordered.map((star: Star) => star.id),
  };
}

function intersectSorted(a: number[], b: number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push(a[i]);
      i += 1;
      j += 1;
    } else if (a[i] < b[j]) i += 1;
    else j += 1;
  }
  return out;
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export interface Snapshot {
  ready: boolean;
  edition: Edition;
  centre: number;
  frames: FrameRecord[];
  organize: OrganizeStat[];
  cumulativeJudgments: number;
  budgetLeft: number;
  budgetOk: boolean;
}

/**
 * 放映台控制器：串行化每次转向，保证两块幕布实际出画后才接受下一动作；
 * 同一帧左右幕使用同一个星表索引（同一次选择），不会各遍历一遍全表。
 */
export class PlanetariumController {
  private indexes = new Map<Edition, CatalogIndex>();
  private organizeStats: OrganizeStat[] = [];
  private frames: FrameRecord[] = [];
  private cumulativeJudgments = 0;
  private seq = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private leftCtx: CanvasRenderingContext2D | null = null;
  private rightCtx: CanvasRenderingContext2D | null = null;
  private listeners = new Set<() => void>();
  private snapshotCache: Snapshot | null = null;

  edition: Edition = 'A';
  centre = 350;
  ready = false;

  bind(left: HTMLCanvasElement, right: HTMLCanvasElement): void {
    this.leftCtx = left.getContext('2d');
    this.rightCtx = right.getContext('2d');
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.snapshotCache = null;
    this.listeners.forEach((listener) => listener());
  }

  getSnapshot(): Snapshot {
    if (!this.snapshotCache) {
      this.snapshotCache = {
        ready: this.ready,
        edition: this.edition,
        centre: this.centre,
        frames: [...this.frames],
        organize: [...this.organizeStats],
        cumulativeJudgments: this.cumulativeJudgments,
        budgetLeft: JUDGMENT_BUDGET - this.cumulativeJudgments,
        budgetOk: this.cumulativeJudgments <= JUDGMENT_BUDGET,
      };
    }
    return this.snapshotCache;
  }

  /** 首次出画前组织星表索引；同一版只组织一次，组织量单独记账。 */
  private async ensureIndex(edition: Edition): Promise<CatalogIndex> {
    const cached = this.indexes.get(edition);
    if (cached) return cached;
    const index = await buildCatalogIndex(edition);
    this.indexes.set(edition, index);
    this.organizeStats.push({
      edition,
      records: index.organizeRecords,
      elapsedMs: index.organizeMs,
    });
    return index;
  }

  /** 排队一个出画动作，等待两块幕布都实际完成绘制后才 resolve。 */
  show(edition: Edition, centre: number): Promise<FrameRecord> {
    const job = this.tail.then(() => this.render(edition, centre));
    this.tail = job.catch(() => undefined);
    return job;
  }

  private async render(edition: Edition, centre: number): Promise<FrameRecord> {
    if (!this.leftCtx || !this.rightCtx) {
      throw new Error('幕布尚未绑定');
    }
    const frameStartedAt = performance.now();
    const index = await this.ensureIndex(edition);

    const left = paintScreen(this.leftCtx, index, centre, 'left');
    const right = paintScreen(this.rightCtx, index, centre, 'right');
    const seamIds = intersectSorted(left.drawnIds, right.drawnIds);

    const frameJudgments = left.stat.judgments + right.stat.judgments;
    this.cumulativeJudgments += frameJudgments;
    if (this.cumulativeJudgments > JUDGMENT_BUDGET) {
      throw new Error(
        `投影判断预算超限：累计 ${this.cumulativeJudgments} > ${JUDGMENT_BUDGET}`,
      );
    }

    // 等待浏览器实际把两块幕布提交到画面，再认定“出画”完成。
    await nextAnimationFrame();
    await nextAnimationFrame();

    const record: FrameRecord = {
      seq: (this.seq += 1),
      edition,
      centre,
      left: left.stat,
      right: right.stat,
      frameJudgments,
      cumulativeJudgments: this.cumulativeJudgments,
      seamIds,
      totalWaitMs: performance.now() - frameStartedAt,
    };
    this.edition = edition;
    this.centre = centre;
    this.ready = true;
    this.frames.push(record);
    this.emit();
    return record;
  }

  /** 走查开始前归零帧计数（索引组织量保留，供复核）。 */
  resetWalkthrough(): void {
    this.frames = [];
    this.cumulativeJudgments = 0;
    this.seq = 0;
    this.ready = false;
    this.emit();
  }

  readPixels(): { left: number[]; right: number[] } {
    if (!this.leftCtx || !this.rightCtx) {
      throw new Error('幕布尚未绑定');
    }
    return {
      left: Array.from(
        this.leftCtx.getImageData(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT).data,
      ),
      right: Array.from(
        this.rightCtx.getImageData(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT).data,
      ),
    };
  }
}
