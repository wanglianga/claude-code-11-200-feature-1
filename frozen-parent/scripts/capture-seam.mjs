// 把 A@0 接缝两侧各 24 列的区域从两块画布读出，4 倍最近邻放大后保存。
// 运行：npm run build 后 node scripts/capture-seam.mjs

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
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
const PORT = 4175;
const W = 240;
const H = 120;
const BAND = 24; // 接缝两侧各取 24 列
const SCALE = 4;

const preview = spawn('npm', ['run', 'preview', '--', '--port', String(PORT)], {
  cwd: ROOT,
  stdio: ['ignore', 'ignore', 'ignore'],
  detached: true,
});

try {
  const url = `http://127.0.0.1:${PORT}/`;
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      if ((await fetch(url)).ok) break;
    } catch {
      /* 等待就绪 */
    }
    if (Date.now() > deadline) throw new Error('预览服务未就绪');
    await new Promise((r) => setTimeout(r, 300));
  }

  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(url);
  await page.waitForSelector('#left-screen');
  await page.click('#reset');
  for (let i = 0; i < 6; i += 1) {
    await page.click('#next');
    await page.waitForFunction(
      (n) => document.querySelectorAll('#frame-table tbody tr').length === n,
      i + 1,
    );
  }
  await page.waitForTimeout(150);

  const png = await page.evaluate(
    ({ W, H, BAND, SCALE }) => {
      const grab = (id) => {
        const c = document.getElementById(id);
        return c.getContext('2d').getImageData(0, 0, W, H);
      };
      const left = grab('left-screen');
      const right = grab('right-screen');
      const bandW = BAND * 2;
      const out = document.createElement('canvas');
      out.width = bandW * SCALE;
      out.height = H * SCALE;
      const ctx = out.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      const tmp = document.createElement('canvas');
      tmp.width = bandW;
      tmp.height = H;
      const tctx = tmp.getContext('2d');
      const band = tctx.createImageData(bandW, H);
      for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < bandW; x += 1) {
          const src = x < BAND ? left : right;
          const sx = x < BAND ? W - BAND + x : x - BAND;
          const si = (y * W + sx) * 4;
          const di = (y * bandW + x) * 4;
          band.data[di] = src.data[si];
          band.data[di + 1] = src.data[si + 1];
          band.data[di + 2] = src.data[si + 2];
          band.data[di + 3] = 255;
        }
      }
      tctx.putImageData(band, 0, 0);
      ctx.drawImage(tmp, 0, 0, out.width, out.height);
      // 接缝标线
      ctx.strokeStyle = '#ff3030';
      ctx.beginPath();
      ctx.moveTo(BAND * SCALE + 0.5, 0);
      ctx.lineTo(BAND * SCALE + 0.5, out.height);
      ctx.stroke();
      return out.toDataURL('image/png').split(',')[1];
    },
    { W, H, BAND, SCALE },
  );

  await mkdir(join(ROOT, 'test-results'), { recursive: true });
  await writeFile(
    join(ROOT, 'test-results', 'seam-A0-zoom.png'),
    Buffer.from(png, 'base64'),
  );
  await browser.close();
  console.log('已保存 test-results/seam-A0-zoom.png（红线为接缝）');
} finally {
  try {
    process.kill(-preview.pid, 'SIGTERM');
  } catch {
    preview.kill();
  }
}
