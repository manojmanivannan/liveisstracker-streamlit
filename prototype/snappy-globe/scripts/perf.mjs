// Throwaway perf harness: drives the built prototype in headless Chromium at a
// phone viewport, samples window.__protoStats, and writes a screenshot.
// Headless Chromium software-renders WebGL here, so numbers are a LOWER BOUND.
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const EXECUTABLE =
  process.env.CHROME_PATH ??
  path.join(homedir(), '.cache/ms-playwright/chromium-1223/chrome-linux64/chrome');
const BASE = process.env.BASE_URL ?? 'http://localhost:5199';
const OUT = path.resolve('perf-artifacts');

async function run({ label, viewport, dpr, cpuThrottle, seconds }) {
  const browser = await chromium.launch({
    executablePath: EXECUTABLE,
    headless: true,
    args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu'],
  });
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: dpr,
    isMobile: viewport.width < 700,
    hasTouch: viewport.width < 700,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  const cdp = await context.newCDPSession(page);
  if (cpuThrottle > 1) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle });
  }

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => {
      const s = window.__protoStats;
      return s && s.fps > 0 && s.tleStatus !== 'loading';
    },
    null,
    { timeout: 30_000 },
  );
  // Let the texture finish decoding and the first fix land.
  await page.waitForTimeout(4000);

  await page.evaluate(() => {
    window.__longTasks = 0;
    try {
      new PerformanceObserver((list) => {
        window.__longTasks += list.getEntries().length;
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // longtask unsupported; leave at zero
    }
  });

  const samples = [];
  for (let i = 0; i < seconds * 2; i++) {
    await page.waitForTimeout(500);
    samples.push(await page.evaluate(() => window.__protoStats));
  }

  await mkdir(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${label}.png`) });

  // Prove the marker is where the fix says it is: centre the camera on the
  // ISS, let it settle, and record position drift over one second.
  await page.locator('button.centre').click();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT, `${label}-iss.png`) });

  // Drag the camera off-axis so the nadir pool and tether are side-on and
  // visible, rather than hidden directly behind the model.
  await page.mouse.move(viewport.width / 2, viewport.height * 0.55);
  await page.mouse.down();
  await page.mouse.move(
    viewport.width / 2 - 55,
    viewport.height * 0.55 + 30,
    { steps: 10 },
  );
  await page.mouse.up();
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, `${label}-nadir.png`) });
  const motion = await page.evaluate(async () => {
    const a = { ...window.__protoStats };
    await new Promise((r) => setTimeout(r, 1000));
    const b = { ...window.__protoStats };
    return {
      dLat: +(b.lat - a.lat).toFixed(5),
      dLng: +(b.lng - a.lng).toFixed(5),
      fps: b.fps,
    };
  });

  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl ? gl.getParameter(gl.RENDERER) : 'no-webgl';
  });

  const fps = samples.map((s) => s.fps).filter((n) => n > 0);
  const p95 = samples.map((s) => s.p95Ms).filter((n) => n > 0);
  const over20 = samples.map((s) => s.over20ms).filter((n) => Number.isFinite(n));
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const result = {
    label,
    viewport: `${viewport.width}x${viewport.height} @${dpr}x`,
    cpuThrottle,
    renderer,
    longTasksDuringWindow: await page.evaluate(() => window.__longTasks ?? 0),
    fps: { avg: +avg(fps).toFixed(1), min: +Math.min(...fps).toFixed(1), max: +Math.max(...fps).toFixed(1) },
    p95Ms: { avg: +avg(p95).toFixed(1), max: +Math.max(...p95).toFixed(1) },
    longFramesInLast240: over20.at(-1) ?? null,
    motion,
    final: samples.at(-1),
    errors: [...new Set(errors)].slice(0, 8),
  };
  await browser.close();
  return result;
}

const results = [];
results.push(
  await run({
    label: 'phone-headless-4x',
    viewport: { width: 390, height: 844 },
    dpr: 2,
    cpuThrottle: 4,
    seconds: 10,
  }),
);
results.push(
  await run({
    label: 'desktop-headless',
    viewport: { width: 1440, height: 900 },
    dpr: 1,
    cpuThrottle: 1,
    seconds: 6,
  }),
);

await writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
