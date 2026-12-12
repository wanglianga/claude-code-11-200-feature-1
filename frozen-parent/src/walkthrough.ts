// 题设固定走查序列：A 版 350 起逐 2 度过零到 12，远跳 120；保持 120 切 B；回 0。

import type { Edition } from './projection';

export interface WalkStep {
  edition: Edition;
  centre: number;
  /** 远跳（与上一帧经度差大于 2 度）标记。 */
  farJump: boolean;
  /** 切换星表版本标记。 */
  editionSwitch: boolean;
}

const A_BEARINGS = [350, 352, 354, 356, 358, 0, 2, 4, 6, 8, 10, 12, 120];

/** 环上两经度的最短有向差（度），结果落在 (-180, 180]。 */
function degreeDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

export function buildWalkthrough(): WalkStep[] {
  const steps: WalkStep[] = A_BEARINGS.map((centre, index) => ({
    edition: 'A' as const,
    centre,
    farJump: index > 0 && degreeDelta(A_BEARINGS[index - 1], centre) !== 2,
    editionSwitch: false,
  }));
  steps.push({ edition: 'B', centre: 120, farJump: false, editionSwitch: true });
  steps.push({ edition: 'B', centre: 0, farJump: true, editionSwitch: false });
  return steps;
}
