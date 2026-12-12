// 端到端走查与像素级核对（Playwright + Chromium，800×640，设备像素比 1）。
// 运行：先 npm run build，再 npm run verify。
// 脚本会自行启动 vite preview（也可用 --url 指定已运行的地址）。

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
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
const OUT_DIR = join(ROOT, 'test-results');
const PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PORT}/`;

const WORLD = 1440;
const HALF = 720;
const SCREEN_W = 240;
const SCREEN_H = 120;
const R = 3;
const DAY_SKY = [11, 19, 40, 255];
const INK = [
  [100, 229, 224, 255], // #64e5e0
  [248, 182, 64, 255], // #f8b640
];
const BUDGET = 5000;

const STEPS = [
  ...[350, 352, 354, 356, 358, 0, 2, 4, 6, 8, 10, 12, 120].map((centre) => ({
    edition: 'A',
    centre,
  })),
  { edition: 'B', centre: 120 },
  { edition: 'B', centre: 0 },
];

const wrap = (dx) => ((((dx + WORLD + HALF) % WORLD) + WORLD) % WORLD) - HALF;
const mod = (v) => ((v % WORLD) + WORLD) % WORLD;

/** 参考实现：不做任何索引优化，逐星投影并按编号升序盖画，生成期望像素。 */
function referencePlate(rows, centre, side) {
  const buf = new Uint8ClampedArray(SCREEN_W * SCREEN_H * 4);
  for (let p = 0; p < buf.length; p += 4) buf.set(DAY_SKY, p);
  const origin = centre * 4;
  const painted = [];
  for (const star of [...rows].sort((a, b) => a.id - b.id)) {
    const delta = wrap(star.longitude - origin);
    const combinedX = delta + SCREEN_W;
    const localX = side === 'left' ? combinedX : combinedX - SCREEN_W;
    const x0 = Math.max(0, localX - R);
    const x1 = Math.min(SCREEN_W - 1, localX + R);
    const y0 = Math.max(0, star.height - R);
    const y1 = Math.min(SCREEN_H - 1, star.height + R);
    if (x0 > x1 || y0 > y1) continue;
    painted.push(star.id);
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        buf.set(INK[star.ink], (y * SCREEN_W + x) * 4);
      }
    }
  }
  return { buf, painted };
}

/** 参考实现：按题设区间规则统计某幕本帧的投影判断数。 */
function referenceJudgments(rows, centre, side) {
  const origin = centre * 4;
  const [lo, hi] =
    side === 'left' ? [-SCREEN_W - R, R - 1] : [-R, SCREEN_W + R - 1];
  const from = mod(origin + lo);
  const to = mod(origin + hi);
  const spans = from <= to ? [[from, to]] : [[from, WORLD - 1], [0, to]];
  let count = 0;
  for (const star of rows) {
    for (const [a, b] of spans) {
      if (star.longitude >= a && star.longitude <= b) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

function diffPixels(expected, actual, label, failures) {
  if (expected.length !== actual.length) {
    failures.push(`${label}：长度不符 ${expected.length} vs ${actual.length}`);
    return;
  }
  let first = -1;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i += 4) {
    if (
      expected[i] !== actual[i] ||
      expected[i + 1] !== actual[i + 1] ||
      expected[i + 2] !== actual[i + 2] ||
      expected[i + 3] !== actual[i + 3]
    ) {
      mismatch += 1;
      if (first < 0) first = i;
    }
  }
  if (mismatch > 0) {
    const px = first / 4;
    failures.push(
      `${label}：${mismatch} 个像素不符，首个位于 (${px % SCREEN_W}, ${Math.floor(px / SCREEN_W)})`,
    );
  }
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* 尚未就绪 */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`预览服务未在 ${timeoutMs}ms 内就绪：${url}`);
}

function startPreview() {
  const child = spawn('npm', ['run', 'preview', '--', '--port', String(PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  child.stdout.on('data', (d) => process.stdout.write(`[preview] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[preview] ${d}`));
  return child;
}

async function readFrameRows(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('#frame-table tbody tr')];
    return rows.map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent.trim()),
    );
  });
}

async function main() {
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) {
    throw new Error('未发现 dist/，请先执行 npm run build');
  }
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const externalUrl = process.argv.includes('--url')
    ? process.argv[process.argv.indexOf('--url') + 1]
    : null;
  const preview = externalUrl ? null : startPreview();
  const url = externalUrl ?? BASE_URL;
  try {
    await waitForServer(url);

    const catalogs = {};
    for (const edition of ['A', 'B']) {
      catalogs[edition] = JSON.parse(
        await readFile(join(ROOT, 'public', 'sky', `${edition}.json`), 'utf8'),
      );
    }

    const browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 800, height: 640 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForSelector('#left-screen');
    await page.click('#reset');

    const report = {
      viewport: { width: 800, height: 640, deviceScaleFactor: 1 },
      budget: BUDGET,
      organize: [],
      frames: [],
      pixelFailures: [],
      assertionFailures: [],
    };

    for (let i = 0; i < STEPS.length; i += 1) {
      const { edition, centre } = STEPS[i];
      await page.click('#next');
      await page.waitForFunction(
        (n) => document.querySelectorAll('#frame-table tbody tr').length === n,
        i + 1,
      );
      // 等待滚动/状态稳定，确保两块幕布均已实际出画
      await page.waitForTimeout(120);

      const rows = catalogs[edition];
      const expectedLeft = referencePlate(rows, centre, 'left');
      const expectedRight = referencePlate(rows, centre, 'right');
      const pixels = await page.evaluate(() => {
        const grab = (id) => {
          const c = document.getElementById(id);
          const ctx = c.getContext('2d');
          return Array.from(ctx.getImageData(0, 0, c.width, c.height).data);
        };
        return { left: grab('left-screen'), right: grab('right-screen') };
      });
      const tag = `帧${i + 1} ${edition}@${centre}`;
      diffPixels(
        expectedLeft.buf,
        pixels.left,
        `${tag} 左幕`,
        report.pixelFailures,
      );
      diffPixels(
        expectedRight.buf,
        pixels.right,
        `${tag} 右幕`,
        report.pixelFailures,
      );

      const expectLeftJudge = referenceJudgments(rows, centre, 'left');
      const expectRightJudge = referenceJudgments(rows, centre, 'right');
      const tableRows = await readFrameRows(page);
      const current = tableRows[i];
      const seamExpected = expectedLeft.painted.filter((id) =>
        expectedRight.painted.includes(id),
      );
      const seamActual = current[8] === '—' ? [] : current[8].split(', ').map(Number);

      const frame = {
        seq: i + 1,
        edition,
        centre,
        left: {
          judgments: Number(current[4].split('/')[0]),
          drawn: Number(current[4].split('/')[1]),
          waitMs: Number(current[4].split('/')[2]),
          expectedJudgments: expectLeftJudge,
          expectedDrawn: expectedLeft.painted.length,
        },
        right: {
          judgments: Number(current[5].split('/')[0]),
          drawn: Number(current[5].split('/')[1]),
          waitMs: Number(current[5].split('/')[2]),
          expectedJudgments: expectRightJudge,
          expectedDrawn: expectedRight.painted.length,
        },
        frameJudgments: Number(current[6]),
        cumulative: Number(current[7]),
        seamExpected,
        seamActual,
        totalWaitMs: Number(current[9]),
      };
      report.frames.push(frame);

      if (frame.left.judgments !== expectLeftJudge) {
        report.assertionFailures.push(
          `${tag} 左幕判断数 ${frame.left.judgments} != 期望 ${expectLeftJudge}`,
        );
      }
      if (frame.right.judgments !== expectRightJudge) {
        report.assertionFailures.push(
          `${tag} 右幕判断数 ${frame.right.judgments} != 期望 ${expectRightJudge}`,
        );
      }
      if (frame.left.drawn !== expectedLeft.painted.length) {
        report.assertionFailures.push(
          `${tag} 左幕落笔 ${frame.left.drawn} != 期望 ${expectedLeft.painted.length}`,
        );
      }
      if (frame.right.drawn !== expectedRight.painted.length) {
        report.assertionFailures.push(
          `${tag} 右幕落笔 ${frame.right.drawn} != 期望 ${expectedRight.painted.length}`,
        );
      }
      if (seamActual.join(',') !== seamExpected.join(',')) {
        report.assertionFailures.push(
          `${tag} 跨接缝星 [${seamActual}] != 期望 [${seamExpected}]`,
        );
      }
      await page.screenshot({
        path: join(OUT_DIR, `frame-${String(i + 1).padStart(2, '0')}-${edition}-${centre}.png`),
        fullPage: true,
      });
    }

    report.organize = await page.evaluate(() =>
      [...document.querySelectorAll('#organize-table tbody tr')].map((row) => {
        const cells = [...row.querySelectorAll('td')].map((c) => c.textContent.trim());
        return { edition: cells[0], records: Number(cells[1]), elapsedMs: Number(cells[2]) };
      }),
    );
    const cumulative = await page.textContent('#cumulative');
    report.cumulativeJudgments = Number(cumulative);
    report.budgetOk = report.cumulativeJudgments <= BUDGET;
    if (!report.budgetOk) {
      report.assertionFailures.push(
        `累计投影判断 ${report.cumulativeJudgments} 超过预算 ${BUDGET}`,
      );
    }

    // B 版专项：727 改高度、728 新增；B 帧两块幕必须同属 B 选择（像素比对已覆盖，再做显式断言）
    const b727 = catalogs.B.find((s) => s.id === 727);
    const b728 = catalogs.B.find((s) => s.id === 728);
    const a728 = catalogs.A.find((s) => s.id === 728);
    if (b727.height !== 48 || b727.longitude !== 1436 || b727.ink !== 1) {
      report.assertionFailures.push(`B 版 727 数据异常：${JSON.stringify(b727)}`);
    }
    if (!b728 || b728.longitude !== 8 || b728.height !== 29 || b728.ink !== 0) {
      report.assertionFailures.push(`B 版 728 数据异常：${JSON.stringify(b728)}`);
    }
    if (a728) report.assertionFailures.push('A 版不应存在 728 号星');

    await page.screenshot({ path: join(OUT_DIR, 'final.png'), fullPage: true });
    await writeFile(
      join(OUT_DIR, 'walkthrough-report.json'),
      JSON.stringify(report, null, 2),
    );

    console.log('\n=== 走查帧记录 ===');
    for (const f of report.frames) {
      console.log(
        `#${String(f.seq).padStart(2, '0')} ${f.edition}@${String(f.centre).padStart(3, '0')} ` +
          `左 ${f.left.judgments}判/${f.left.drawn}画/${f.left.waitMs.toFixed(2)}ms ` +
          `右 ${f.right.judgments}判/${f.right.drawn}画/${f.right.waitMs.toFixed(2)}ms ` +
          `帧计 ${f.frameJudgments} 累计 ${f.cumulative} 接缝[${f.seamExpected.join(',')}]`,
      );
    }
    console.log('\n=== 首次出画前组织量 ===');
    for (const o of report.organize) {
      console.log(`${o.edition} 版：${o.records} 条，组织等待 ${o.elapsedMs.toFixed(2)}ms`);
    }
    console.log(`\n累计投影判断：${report.cumulativeJudgments} / ${BUDGET}（${report.budgetOk ? '达标' : '超限'}）`);
    console.log(`像素不符：${report.pixelFailures.length} 项；断言不符：${report.assertionFailures.length} 项`);
    if (report.pixelFailures.length) console.log(report.pixelFailures.join('\n'));
    if (report.assertionFailures.length) console.log(report.assertionFailures.join('\n'));

    await browser.close();
    if (report.pixelFailures.length || report.assertionFailures.length) {
      process.exitCode = 1;
    }
  } finally {
    if (preview) {
      try {
        process.kill(-preview.pid, 'SIGTERM');
      } catch {
        preview.kill();
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
