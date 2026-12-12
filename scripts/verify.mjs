// 点选/星号回读验收：800×640、设备像素比 1 的空缓存 Chromium 驱动 dist 静态产物。
// 运行：npm run build 后 npm run verify（先起 vite preview，再跑本脚本）。
//
// 断言：
// 1) 0 度正装：按七个坐标依次点击，回读星号与服务端参考实现一致；边缘边角命中、
//    重叠取最大星号、空白清除均在列；同时用画布像素核验该点实际颜色 = 回读星号的墨色。
// 2) 354 度正装、354 度倒装、0 度正装：每次出画后按对应七个坐标点选，同样核验。
// 3) 首次点选与同一姿态继续点选分开记录：首点准备量 = 星表条数，继续点选准备量 = 0；
//    并记录准备/继续等待。
// 4) 初次出画到末次点选，实际参与逐星判定的记录数累计 ≤ 250。

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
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

const W = 240;
const H = 120;
const WORLD = 1440;
const HALF = 720;
const R = 3;
const BUDGET = 250;
const INK = [
  [100, 229, 224], // #64e5e0
  [248, 182, 64], // #f8b640
];
const BG = [11, 19, 40]; // #0b1328

const wrap = (d) => ((((d + WORLD + HALF) % WORLD) + WORLD) % WORLD) - HALF;

/** 参考投影：与页面同规则（环上最短差、方块相交保留、倒装 180 度旋转）。 */
function projectDots(rows, centre, flip) {
  const origin = centre * 4;
  const dots = [];
  for (const star of rows) {
    const baseX = wrap(star.longitude - origin) + W / 2;
    if (baseX < -R || baseX > W - 1 + R) continue;
    dots.push({
      id: star.id,
      ink: star.ink,
      x: flip ? W - 1 - baseX : baseX,
      y: flip ? H - 1 - star.height : star.height,
    });
  }
  dots.sort((a, b) => a.id - b.id);
  return dots;
}

/** 参考命中：7×7 方块判定，重叠取最大星号，空白 0。 */
function referencePick(dots, px, py) {
  let best = 0;
  let judgments = 0;
  const candidates = [];
  for (const dot of dots) {
    if (Math.abs(dot.x - px) <= R) {
      judgments += 1;
      candidates.push(dot.id);
      if (Math.abs(dot.y - py) <= R && dot.id > best) best = dot.id;
    }
  }
  return { starId: best, judgments, candidates };
}

/** 该点应由哪颗星覆盖（参考像素视角）：返回覆盖该像素的最大星号及其墨色。 */
function referencePixel(dots, px, py) {
  let best = 0;
  for (const dot of dots) {
    if (Math.abs(dot.x - px) <= R && Math.abs(dot.y - py) <= R && dot.id > best) {
      best = dot.id;
    }
  }
  if (best === 0) return { id: 0, rgb: BG };
  const dot = dots.find((d) => d.id === best);
  return { id: best, rgb: INK[dot.ink] };
}

const POSES = [
  { version: 'A', centre: 0, flip: false },
  { version: 'A', centre: 354, flip: false },
  { version: 'A', centre: 354, flip: true },
  { version: 'A', centre: 0, flip: false },
];

const COORDS = {
  'A-0-0': [
    [120, 35],
    [121, 35],
    [125, 40],
    [137, 35],
    [172, 38],
    [50, 3],
    [22, 9],
  ],
  'A-354-0': [
    [144, 35],
    [145, 35],
    [149, 40],
    [161, 35],
    [196, 38],
    [50, 3],
    [22, 9],
  ],
  'A-354-1': [
    [95, 84],
    [94, 84],
    [90, 79],
    [78, 84],
    [43, 81],
    [189, 116],
    [217, 110],
  ],
};

const poseKey = (p) => `${p.version}-${p.centre}-${Number(p.flip)}`;

let failures = 0;
function assert(condition, message) {
  if (!condition) {
    failures += 1;
    console.error(`  ✗ ${message}`);
  }
}

async function startPreview() {
  const child = spawn(
    process.execPath,
    [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview',
      '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('preview 启动超时')), 20000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes(`${PORT}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('error', reject);
  });
  return child;
}

async function waitReady(page, expectedKey) {
  await page.waitForFunction(
    (key) => document.querySelector('main')?.getAttribute('data-ready') === key,
    expectedKey,
    { timeout: 15000 },
  );
}

/**
 * 探测构建实际请求的星表：复用同一个浏览器/页面首次加载，抓 sky 请求判断编码。
 * 仅用于选对参考数据的编码，与页面逻辑无关。
 */
async function probeFrozen(page) {
  let frozen = null;
  page.on('request', (request) => {
    const match = request.url().match(/\/sky\/[AB](-frozen)?\.json/);
    if (match && frozen === null) frozen = Boolean(match[1]);
  });
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => document.querySelector('main')?.getAttribute('data-ready') !== null,
    null,
    { timeout: 15000 },
  );
  return frozen ?? true;
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  const server = await startPreview();
  const report = { frozen: false, poses: [], clicks: [], totalJudgments: 0, budget: BUDGET };
  let browser = null;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 800, height: 640 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    // 探测当前构建选用的星表编码（.env 的 VITE_SKY_CASE 决定是否用四列压缩版）。
    const frozen = await probeFrozen(page);
    report.frozen = frozen;
    const tablePath = (v) =>
      join(ROOT, 'public/sky', `${v}${frozen ? '-frozen' : ''}.json`);

    const tables = {
      A: JSON.parse(await readFile(tablePath('A'), 'utf8')),
      B: JSON.parse(await readFile(tablePath('B'), 'utf8')),
    };

    await waitReady(page, 'A-0-0');

    let expectedCumulative = 0;
    for (let p = 0; p < POSES.length; p += 1) {
      const pose = POSES[p];
      const key = poseKey(pose);
      const rows = tables[pose.version].map((r) =>
        Array.isArray(r)
          ? { id: r[0], longitude: r[1], height: r[2], ink: r[3] }
          : r,
      );
      const dots = projectDots(rows, pose.centre, pose.flip);

      // 设置姿态：版本 / 朝向 / 倒装。
      if (p > 0) {
        await page.selectOption('#edition', pose.version);
        await page.selectOption('#centre', String(pose.centre));
        const isFlip = await page.isChecked('#flip');
        if (isFlip !== pose.flip) await page.click('#flip');
        await waitReady(page, key);
      }

      const canvas = page.locator('#sky');
      const box = await canvas.boundingBox();
      if (!box) throw new Error('找不到画布');
      const scaleX = box.width / W;
      const scaleY = box.height / H;

      const coords = COORDS[key] ?? COORDS['A-0-0'];
      const poseReport = {
        key,
        version: pose.version,
        centre: pose.centre,
        flip: pose.flip,
        visible: dots.length,
        clicks: [],
      };

      for (let c = 0; c < coords.length; c += 1) {
        const [px, py] = coords[c];
        const expected = referencePick(dots, px, py);
        const expectedPixel = referencePixel(dots, px, py);
        // 点击像素格中心：CSS 坐标 = (px+0.5)*scale。
        const clientX = box.x + (px + 0.5) * scaleX;
        const clientY = box.y + (py + 0.5) * scaleY;
        await page.mouse.click(clientX, clientY);

        const readback = await page.$eval('#selected', (el) => ({
          star: Number(el.getAttribute('data-star')),
          text: el.textContent?.trim() ?? '',
        }));

        // 用画布自身像素核验该点实际覆盖归属（真正盖在最上面的颜色）。
        const pixel = await page.$eval(
          '#sky',
          (cv, pt) => {
            const ctx = cv.getContext('2d');
            const data = ctx.getImageData(pt[0], pt[1], 1, 1).data;
            return [data[0], data[1], data[2], data[3]];
          },
          [px, py],
        );
        const pixelMatches =
          pixel[0] === expectedPixel.rgb[0] &&
          pixel[1] === expectedPixel.rgb[1] &&
          pixel[2] === expectedPixel.rgb[2];

        const rowText = await page.$$eval('#click-table tbody tr', (trs) =>
          trs.map((tr) =>
            [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim() ?? ''),
          ),
        );
        const lastRow = rowText[rowText.length - 1];
        const state = {
          poseKey: key,
          x: px,
          y: py,
          expect: expected.starId,
          readback: readback.star,
          readbackText: readback.text,
          pixel: pixel.slice(0, 3),
          expectPixel: expectedPixel.rgb,
          pixelMatches,
          expectedJudgments: expected.judgments,
          expectedCandidates: expected.candidates,
          rowText: lastRow,
        };
        poseReport.clicks.push(state);
        report.clicks.push(state);

        assert(
          readback.star === expected.starId,
          `${key} (${px},${py}) 回读 ${readback.star} ≠ 期望 ${expected.starId}`,
        );
        assert(
          pixelMatches,
          `${key} (${px},${py}) 像素 ${pixel.slice(0, 3)} ≠ 期望 ${expectedPixel.rgb}`,
        );
        assert(
          lastRow && lastRow[6] === String(expected.judgments),
          `${key} (${px},${py}) 判定条数不符：${lastRow?.[6]} ≠ ${expected.judgments}`,
        );

        // 空白的点击必须回读为 0 / 未选中。
        if (expected.starId === 0) {
          assert(
            readback.text === '未选中',
            `${key} (${px},${py}) 空白未清除选择：${readback.text}`,
          );
        }

        // 首点准备 = 星表条数；继续点选准备为 0。
        const isFirst = c === 0;
        const prepCell = lastRow?.[4];
        if (isFirst) {
          assert(
            prepCell === String(dots.length),
            `${key} 首点准备 ${prepCell} ≠ 可见星点 ${dots.length}`,
          );
        } else {
          assert(prepCell === '—', `${key} 继续点选不应再准备，实际 ${prepCell}`);
        }

        // 首/续标记与准备等待列（同一姿态首点触发准备，其后续为 0）。
        assert(
          lastRow?.[3] === (isFirst ? '首次' : '继续'),
          `${key} 第 ${c + 1} 次首/续标记 ${lastRow?.[3]}`,
        );
        const prepWait = lastRow?.[5];
        if (isFirst) {
          assert(
            prepWait !== '—',
            `${key} 首点应记录准备等待，实际 ${prepWait}`,
          );
        } else {
          assert(prepWait === '—', `${key} 继续点选不应有准备等待`);
        }

        expectedCumulative += expected.judgments;
        const cumText = await page.textContent('#cumulative');
        assert(
          Number(cumText?.trim()) === expectedCumulative,
          `${key} 累计判定 ${cumText} ≠ 期望 ${expectedCumulative}`,
        );
        report.totalJudgments = expectedCumulative;
      }
      report.poses.push(poseReport);
    }

    // 预算：从初次出画到末次点选累计逐星判定 ≤ 250。
    const finalCumulative = Number((await page.textContent('#cumulative'))?.trim());
    const budgetOk = await page.$eval('#budget-ok', (el) => el.getAttribute('data-ok'));
    assert(finalCumulative <= BUDGET, `累计判定 ${finalCumulative} > 预算 ${BUDGET}`);
    assert(budgetOk === 'true', `页面预算标记 ${budgetOk} ≠ true`);

    // 姿态汇总表：首点/继续等待分开记录（页面上可直接复核）。
    const poseRows = await page.$$eval('#pose-table tbody tr', (trs) =>
      trs.map((tr) =>
        [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim() ?? ''),
      ),
    );
    report.poseSummary = poseRows;
    const poseKeys = new Set(report.clicks.map((c) => c.poseKey));
    assert(
      poseRows.length === poseKeys.size,
      `姿态汇总行 ${poseRows.length} ≠ 实际姿态 ${poseKeys.size}`,
    );

    report.finalCumulative = finalCumulative;
    report.consoleErrors = consoleErrors;
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
  report.failures = failures;
  await writeFile(
    join(OUT_DIR, 'click-report.json'),
    JSON.stringify(report, null, 2),
  );

  console.log(`\n累计逐星判定：${report.finalCumulative} / 预算 ${BUDGET}`);
  console.log(`点选记录：${report.clicks.length} 条，姿态 ${report.poses.length} 个`);
  if (failures > 0) {
    console.error(`\n失败 ${failures} 项，详见 test-results/click-report.json`);
    process.exitCode = 1;
  } else {
    console.log('全部断言通过。');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
