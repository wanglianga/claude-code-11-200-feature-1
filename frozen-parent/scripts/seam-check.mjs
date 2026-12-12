// 专项核对：
// 1) 120 度切 B（727/728 均在视野外）：两版像素必须完全一致，证明左右幕同属一次选择；
// 2) 0 度 A→B：实际像素差异只允许出现在 727 迁移区与 728 新增区；
// 3) A@0 全部跨接缝星：合并缓冲中 7×7 方块 49 格齐全，左右两侧各承担自己的半幅。
// 运行：npm run build 后 node scripts/seam-check.mjs

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require('playwright');
} catch {
  playwright = require('/opt/node-22/lib/node_modules/playwright');
}
const { chromium } = playwright;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4174;
const WORLD = 1440;
const HALF = 720;
const R = 3;
const W = 240;
const H = 120;
const BG = [11, 19, 40];
const wrap = (dx) => ((((dx + WORLD + HALF) % WORLD) + WORLD) % WORLD) - HALF;

const STEPS = [
  ...[350, 352, 354, 356, 358, 0, 2, 4, 6, 8, 10, 12, 120].map((centre) => ({
    edition: 'A',
    centre,
  })),
  { edition: 'B', centre: 120 },
  { edition: 'B', centre: 0 },
];

function startPreview() {
  const child = spawn(
    'npm',
    ['run', 'preview', '--', '--port', String(PORT)],
    { cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore'], detached: true },
  );
  return child;
}

async function waitForServer(url) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* 等待就绪 */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`预览服务未就绪：${url}`);
}

async function grabCombined(page) {
  return page.evaluate(() => {
    const grab = (id) => {
      const c = document.getElementById(id);
      return Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data);
    };
    return { left: grab('left-screen'), right: grab('right-screen') };
  });
}

function isBg(buf, x, y) {
  const i = (y * W + x) * 4;
  return buf[i] === BG[0] && buf[i + 1] === BG[1] && buf[i + 2] === BG[2];
}

async function main() {
  const preview = startPreview();
  const failures = [];
  try {
    const url = `http://127.0.0.1:${PORT}/`;
    await waitForServer(url);
    const catalogs = {};
    for (const edition of ['A', 'B']) {
      catalogs[edition] = JSON.parse(
        await readFile(join(ROOT, 'public', 'sky', `${edition}.json`), 'utf8'),
      );
    }

    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(url);
    await page.waitForSelector('#left-screen');
    await page.click('#reset');

    const plates = [];
    for (let i = 0; i < STEPS.length; i += 1) {
      await page.click('#next');
      await page.waitForFunction(
        (n) => document.querySelectorAll('#frame-table tbody tr').length === n,
        i + 1,
      );
      await page.waitForTimeout(100);
      plates.push(await grabCombined(page));
    }

    // --- 检查 1：A@120（帧13）与 B@120（帧14）逐像素一致 ---
    const a120 = plates[12];
    const b120 = plates[13];
    const diffs120 = [];
    for (const side of ['left', 'right']) {
      for (let i = 0; i < a120[side].length; i += 4) {
        if (
          a120[side][i] !== b120[side][i] ||
          a120[side][i + 1] !== b120[side][i + 1] ||
          a120[side][i + 2] !== b120[side][i + 2]
        ) {
          diffs120.push([side, (i / 4) % W, Math.floor(i / 4 / W)]);
        }
      }
    }
    if (diffs120.length !== 0) {
      failures.push(`120 度切版后出现 ${diffs120.length} 个意外像素差异：${JSON.stringify(diffs120.slice(0, 5))}`);
    } else {
      console.log('✓ 120 度切 B：两版视野内像素完全一致（727/728 均在屏外），左右幕同属一次选择');
    }

    // --- 检查 2：A@0（帧6）与 B@0（帧15）差异区域 ---
    const a0 = plates[5];
    const b0 = plates[14];
    const s727A = catalogs.A.find((s) => s.id === 727);
    const s727B = catalogs.B.find((s) => s.id === 727);
    const s728 = catalogs.B.find((s) => s.id === 728);
    const combinedX = (star) => wrap(star.longitude) + W;
    // 跨接缝的方块返回左右两个裁切部分，普通方块只返回一个部分
    const portionsOf = (star) => {
      const cx = combinedX(star);
      const gx0 = cx - R;
      const gx1 = cx + R;
      const y0 = star.height - R;
      const y1 = star.height + R;
      const portions = [];
      if (gx0 <= W - 1) {
        portions.push({
          side: 'left',
          x0: Math.max(0, gx0),
          x1: Math.min(W - 1, gx1),
          y0,
          y1,
        });
      }
      if (gx1 >= W) {
        portions.push({
          side: 'right',
          x0: Math.max(0, gx0 - W),
          x1: Math.min(W - 1, gx1 - W),
          y0,
          y1,
        });
      }
      return portions;
    };
    const allowed = [];
    for (const star of [s727A, s727B, s728]) {
      for (const b of portionsOf(star)) {
        for (let y = b.y0; y <= b.y1; y += 1) {
          for (let x = b.x0; x <= b.x1; x += 1) {
            allowed.push(`${b.side}:${x},${y}`);
          }
        }
      }
    }
    const allowedSet = new Set(allowed);
    const actualDiffs = [];
    for (const side of ['left', 'right']) {
      for (let i = 0; i < a0[side].length; i += 4) {
        if (
          a0[side][i] !== b0[side][i] ||
          a0[side][i + 1] !== b0[side][i + 1] ||
          a0[side][i + 2] !== b0[side][i + 2]
        ) {
          const idx = i / 4;
          actualDiffs.push(`${side}:${idx % W},${Math.floor(idx / W)}`);
        }
      }
    }
    const outside = actualDiffs.filter((key) => !allowedSet.has(key));
    if (outside.length) {
      failures.push(`0 度 A→B 存在预期区域外的像素差异 ${outside.length} 个：${outside.slice(0, 5).join(' ')}`);
    } else {
      console.log(`✓ 0 度 A→B：${actualDiffs.length} 个差异像素全部落在 727 迁移区（h39→48）与 728 新增区内`);
    }
    // 728 新增区在 B 版右幕必须确实上色（728 完全位于右幕）
    const ink728 = [100, 229, 224];
    let painted728 = 0;
    for (const b of portionsOf(s728)) {
      for (let y = b.y0; y <= b.y1; y += 1) {
        for (let x = b.x0; x <= b.x1; x += 1) {
          const i = (y * W + x) * 4;
          if (b0[b.side].slice(i, i + 3).join() === ink728.join()) painted728 += 1;
        }
      }
    }
    if (painted728 !== 49) failures.push(`728 新增方块期望 49 格青色，实际 ${painted728} 格`);
    else console.log('✓ B 版 728 号新星：右幕 7×7 共 49 格青色齐全');

    // --- 检查 3：A@0 跨接缝星在合并缓冲中 49 格齐全、两侧分担 ---
    const seamIds = [321, 435, 651, 721, 722, 723];
    for (const id of seamIds) {
      const star = catalogs.A.find((s) => s.id === id);
      const cx = combinedX(star);
      const x0 = cx - R;
      const x1 = cx + R;
      const y0 = star.height - R;
      const y1 = star.height + R;
      if (!(x0 <= W - 1 && x1 >= W)) {
        failures.push(`星 ${id} 实际未跨接缝（combinedX=${cx}）`);
        continue;
      }
      let painted = 0;
      let leftCells = 0;
      let rightCells = 0;
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const side = x < W ? 'left' : 'right';
          const lx = x < W ? x : x - W;
          if (!isBg(a0[side], lx, y)) {
            painted += 1;
            if (side === 'left') leftCells += 1;
            else rightCells += 1;
          }
        }
      }
      const expectLeft = (W - x0) * 7;
      const expectRight = (x1 - W + 1) * 7;
      if (painted !== 49 || leftCells !== expectLeft || rightCells !== expectRight) {
        failures.push(`星 ${id} 接缝方块不完整：总 ${painted}/49，左 ${leftCells}/${expectLeft}，右 ${rightCells}/${expectRight}`);
      }
    }
    if (!failures.some((f) => f.includes('接缝方块不完整'))) {
      console.log(`✓ A@0 六颗跨接缝星 [${seamIds.join(', ')}]：每颗 49 格齐全，左右幕各画可见半幅`);
    }

    await browser.close();
    if (failures.length) {
      console.error('\n专项核对失败：');
      for (const f of failures) console.error(' -', f);
      process.exitCode = 1;
    } else {
      console.log('\n全部专项核对通过。');
    }
  } finally {
    try {
      process.kill(-preview.pid, 'SIGTERM');
    } catch {
      preview.kill();
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
