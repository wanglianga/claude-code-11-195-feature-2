#!/usr/bin/env node
/*
 * 答题卡疑点复核台 —— 限速验收脚本
 *
 * 验收条件（来自题目）：
 *  - 视口 860×680 空缓存 Chromium，下载 800 KiB/s，往返 120 ms
 *  - 轮一：冷开只核甲卡 r1 第 1 题即离开，1.8 s 内看到可操作的正确图面，
 *    到离开最多收到 160 KiB 答题卡图像
 *  - 轮二：冷开 q1 → q2 → q3 → q5 → q1，再快速切乙卡同号题，
 *    后续各次正确纸面须在 800 ms 内可操作
 *  - 记录实收图像量、同条往返、跨条换卡等待
 *  - 用实际纸面像素核查浅涂、双涂、空白、接边拼绘、签认归属与重开证据
 */
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const os = require('node:os');

const PLAYWRIGHT_GLOBAL = '/opt/node-22/lib/node_modules/playwright';
let chromium;
try {
  ({ chromium } = require(PLAYWRIGHT_GLOBAL));
} catch {
  ({ chromium } = require('playwright'));
}

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8765/';
const THROUGHPUT = 800 * 1024; // 800 KiB/s（字节/秒）
const LATENCY = 120; // ms
const VIEWPORT = { width: 860, height: 680 };
const ROUND1_BUDGET_MS = 1800;
const ROUND1_BUDGET_BYTES = 160 * 1024;
const LATER_BUDGET_MS = 800;

const OPTION_CENTERS = [134, 230, 326, 422];
const STRIP_FILES = {
  'A-r1': [82290, 73216, 73107, 63982],
  'A-r2': [82311, 73214, 73166, 64049],
  'B-r1': [81960, 73280, 73087, 64000],
};

function findChrome() {
  // 完整 Chromium 在当前容器内经 Playwright 管道启动会 SIGTRAP；
  // chrome-headless-shell 实测可渲染、可走 CDP，作为验收浏览器。
  const candidates = [
    join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
    join(os.homedir(), '.cache/ms-playwright/chromium-1148/chrome-linux/chrome'),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error('找不到预装 Chromium');
  return hit;
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` —— ${detail}` : ''}`);
}

async function newThrottledContext(browser) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: LATENCY,
    downloadThroughput: THROUGHPUT,
    uploadThroughput: THROUGHPUT,
  });
  // 独立口径：用 CDP 记录每条 HTTP 响应的实收编码字节，与应用台账互证。
  const requestUrls = new Map();
  const responseBytes = [];
  cdp.on('Network.requestWillBeSent', (e) => requestUrls.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => {
    responseBytes.push({ url: requestUrls.get(e.requestId) || '', encoded: e.encodedDataLength, at: performance.now() });
  });
  cdp._responseBytes = responseBytes;
  cdp._scanBytes = () =>
    responseBytes.filter((r) => r.url.includes('/scans/')).reduce((s, r) => s + r.encoded, 0);
  return { context, page, cdp };
}

async function waitOperable(page, expectedPaper, timeoutMs) {
  const t0 = performance.now();
  await page.waitForFunction(
    (paper) => {
      const canvas = document.getElementById('paper');
      const verdict = document.getElementById('verdict');
      // 可操作 = 正确纸面已绘制且改判下拉可用；保存键在选定结论前保持禁用是预期行为。
      return canvas && canvas.dataset.paper === paper && verdict && !verdict.disabled;
    },
    expectedPaper,
    { timeout: timeoutMs },
  );
  return performance.now() - t0;
}

async function ledger(page) {
  return page.evaluate(() => window.__EVIDENCE_LEDGER__ || []);
}

async function networkImageBytes(page) {
  const rows = await ledger(page);
  return rows.filter((r) => r.source === 'network').reduce((s, r) => s + r.bytes, 0);
}

async function selectTarget(page, card, revision, question) {
  await page.selectOption('#card', card);
  await page.selectOption('#revision', revision);
  await page.selectOption('#question', String(question));
}

async function roundOne(browser) {
  console.log('\n===== 轮一：冷开 A/r1/q1 即离开 =====');
  const { context, page, cdp } = await newThrottledContext(browser);
  const navStart = performance.now();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  const elapsed = await waitOperable(page, 'A/r1/q1', ROUND1_BUDGET_MS);
  const sinceNav = performance.now() - navStart;
  const bytes = await networkImageBytes(page);
  const rows = await ledger(page);
  const cdpBytes = cdp._scanBytes();
  console.log(`  可操作耗时 ${elapsed.toFixed(0)} ms（导航起 ${sinceNav.toFixed(0)} ms）`);
  console.log(`  实收答题卡图像 ${bytes} 字节 = ${(bytes / 1024).toFixed(1)} KiB（CDP 口径 ${cdpBytes} B）；台账：`, rows.map((r) => `${r.key}:${r.source}`).join(', '));
  check('轮一 1.8s 内可操作', sinceNav <= ROUND1_BUDGET_MS, `${sinceNav.toFixed(0)} ms`);
  check('轮一图像 ≤160 KiB 且只拉第 0 带', bytes <= ROUND1_BUDGET_BYTES && rows.length === 1 && rows[0].key === 'A-r1-strip0', `${(bytes / 1024).toFixed(1)} KiB`);
  check('轮一图像量与文件实际大小一致（CDP 仅多出响应头）', bytes === STRIP_FILES['A-r1'][0] && cdpBytes - bytes < 250, `${bytes} B / CDP ${cdpBytes} B（差 ${cdpBytes - bytes} B 响应头）`);
  await context.close();
}

async function roundTwo(browser) {
  console.log('\n===== 轮二：q1→q2→q3→q5→q1，再切乙卡同号题 =====');
  const { context, page, cdp } = await newThrottledContext(browser);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitOperable(page, 'A/r1/q1', ROUND1_BUDGET_MS);

  const steps = [
    { target: ['A', 'r1', 2], label: '同条 q1→q2' },
    { target: ['A', 'r1', 3], label: '同条 q2→q3' },
    { target: ['A', 'r1', 5], label: '跨条 q3→q5（接边题，下载带1）' },
    { target: ['A', 'r1', 1], label: 'q5→q1 回退（带0 内存命中）' },
    { target: ['B', 'r1', 1], label: '跨条换卡 A→B 同号题（下载 B 带0）' },
  ];
  const timings = [];
  for (const step of steps) {
    const t0 = performance.now();
    await selectTarget(page, ...step.target);
    const [card, rev, q] = step.target;
    const wait = await waitOperable(page, `${card}/${rev}/q${q}`, LATER_BUDGET_MS);
    const total = performance.now() - t0;
    timings.push({ ...step, wait, total });
    console.log(`  ${step.label.padEnd(34)} 可操作等待 ${wait.toFixed(0)} ms（含操作 ${total.toFixed(0)} ms）`);
    check(`后续纸面 <800ms：${step.label}`, wait < LATER_BUDGET_MS, `${wait.toFixed(0)} ms`);
  }

  const bytes = await networkImageBytes(page);
  const rows = await ledger(page);
  const expected = STRIP_FILES['A-r1'][0] + STRIP_FILES['A-r1'][1] + STRIP_FILES['B-r1'][0];
  const cdpBytes = cdp._scanBytes();
  console.log(`  轮二实收图像 ${bytes} 字节 = ${(bytes / 1024).toFixed(1)} KiB（CDP 口径 ${cdpBytes} B，预期 A带0+A带1+B带0 = ${expected} B）`);
  check('轮二只下载 A带0、A带1、B带0 三个证据（CDP 仅多出 3 份响应头）', bytes === expected && cdpBytes - expected < 750, `${bytes} B / CDP ${cdpBytes} B（差 ${cdpBytes - expected} B 响应头）`);
  const memoryHits = rows.filter((r) => r.source === 'memory').length;
  console.log(`  同条往返/回退的内存命中次数：${memoryHits}`);
  check('同条往返走内存不产生网络请求', memoryHits >= 4, `${memoryHits} 次内存命中`);
  await context.close();
  return timings;
}

// —— 像素核查：在不限速上下文里读图，避免污染限速台账 ——
async function pixelAudit(browser) {
  console.log('\n===== 实际纸面像素核查（浅涂/双涂/空白/接边拼绘） =====');
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });

  const measure = async (card, rev, q) => {
    await selectTarget(page, card, rev, q);
    await waitOperable(page, `${card}/${rev}/q${q}`, 8000);
    return page.evaluate(
      async ({ card, rev, q, CENTERS }) => {
        const canvas = document.getElementById('paper');
        const ctx = canvas.getContext('2d');
        const cy = 22;
        const means = CENTERS.map((cx) => {
          const vals = [];
          for (let dy = -9; dy <= 9; dy += 1) {
            for (let dx = -9; dx <= 9; dx += 1) {
              if (dx * dx + dy * dy <= 81) {
                const d = ctx.getImageData(cx + dx, cy + dy, 1, 1).data;
                vals.push((d[0] + d[1] + d[2]) / 3);
              }
            }
          }
          return vals.reduce((a, b) => a + b, 0) / vals.length;
        });
        // 接缝标注线（y=22 附近）是否出现红色虚线像素
        let redPixels = 0;
        for (let x = 0; x < 560; x += 7) {
          const d = ctx.getImageData(x, 22, 1, 1).data;
          if (d[0] > 150 && d[1] < 90 && d[2] < 90) redPixels += 1;
        }
        return { means, redPixels, paper: canvas.dataset.paper };
      },
      { card, rev, q, CENTERS: OPTION_CENTERS },
    );
  };

  const light = await measure('A', 'r1', 1);
  console.log('  A/r1/q1 四位内圈均值:', light.means.map((m) => m.toFixed(1)).join(', '));
  check('浅涂：A/r1/q1 仅 B 位呈浅灰（100~185），其余接近纸面底色', light.means[1] > 100 && light.means[1] < 185 && light.means.every((m, i) => i === 1 || m > 185));

  const dbl = await measure('B', 'r1', 1);
  console.log('  B/r1/q1 四位内圈均值:', dbl.means.map((m) => m.toFixed(1)).join(', '));
  check('双涂：B/r1/q1 A、C 两位深涂（<120），B、D 未涂', dbl.means[0] < 120 && dbl.means[2] < 120 && dbl.means[1] > 185 && dbl.means[3] > 185);

  const blank = await measure('A', 'r1', 4);
  console.log('  A/r1/q4 四位内圈均值:', blank.means.map((m) => m.toFixed(1)).join(', '));
  check('空白：A/r1/q4 四位均接近底色（>185）', blank.means.every((m) => m > 185));

  const seam = await measure('A', 'r1', 5);
  console.log('  A/r1/q5 接边线红色像素数:', seam.redPixels);
  check('接边题：q5 画布带跨带标注且纸面归属正确', seam.redPixels >= 20 && seam.paper === 'A/r1/q5');

  // 拼绘保真：用条带原图在离屏画布按同样几何拼一遍，与显示画布逐像素比对。
  // 目标切换在页面外通过 Playwright 完成，避免在 evaluate 里伪造 DOM 事件。
  async function buildReference(card, rev, q) {
    return page.evaluate(
      async ({ card, rev, q }) => {
        const BAND_BOUNDS = [0, 198, 374, 550, 704];
        const y0 = (q - 1) * 44;
        const y1 = y0 + 44;
        const bands = [];
        for (let b = 0; b < 4; b += 1) if (y1 > BAND_BOUNDS[b] && y0 < BAND_BOUNDS[b + 1]) bands.push(b);
        const off = document.createElement('canvas');
        off.width = 560;
        off.height = 44;
        const octx = off.getContext('2d');
        for (const b of bands) {
          const res = await fetch(`./scans/${card}-${rev}-strip${b}.png`);
          const bm = await createImageBitmap(await res.blob());
          const sy = Math.max(y0, BAND_BOUNDS[b]) - BAND_BOUNDS[b];
          const dy = Math.max(y0, BAND_BOUNDS[b]) - y0;
          const h = Math.min(y1, BAND_BOUNDS[b + 1]) - Math.max(y0, BAND_BOUNDS[b]);
          octx.drawImage(bm, 0, sy, 560, h, 0, dy, 560, h);
        }
        return Array.from(octx.getImageData(0, 0, 560, 44).data);
      },
      { card, rev, q },
    );
  }

  async function diffAgainstShown(card, rev, q, ignoreRed) {
    const reference = await buildReference(card, rev, q);
    await selectTarget(page, card, rev, q);
    await waitOperable(page, `${card}/${rev}/q${q}`, 8000);
    return page.evaluate(
      ({ reference, ignoreRed }) => {
        const shown = document.getElementById('paper').getContext('2d').getImageData(0, 0, 560, 44).data;
        let mismatch = 0;
        for (let i = 0; i < reference.length; i += 4) {
          const isRedMark = shown[i] > 150 && shown[i + 1] < 90 && shown[i + 2] < 90;
          if (ignoreRed && isRedMark) continue;
          if (reference[i] !== shown[i] || reference[i + 1] !== shown[i + 1] || reference[i + 2] !== shown[i + 2]) mismatch += 1;
        }
        return { mismatch, total: reference.length / 4 };
      },
      { reference, ignoreRed },
    );
  }

  const fid3 = await diffAgainstShown('A', 'r1', 3, false);
  const fid5 = await diffAgainstShown('A', 'r1', 5, true);
  console.log(`  拼绘保真 q3 差异像素 ${fid3.mismatch}/${fid3.total}；q5(忽略标注线) ${fid5.mismatch}/${fid5.total}`);
  check('普通题画布与条带拼合逐像素一致', fid3.mismatch === 0);
  check('接边题两半拼合逐像素一致（忽略红色标注）', fid5.mismatch === 0);
  await context.close();
}

// —— 防陈旧：旧纸面绝不能在新目标名下充当证据 ——
async function staleGuard(browser) {
  console.log('\n===== 防陈旧：慢网切换时不得借旧纸面确认 =====');
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const held = [];
  await page.route('**/scans/B-r1-strip0.png', async (route) => {
    await new Promise((resolve) => held.push(resolve));
    route.continue();
  });
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitOperable(page, 'A/r1/q1', 8000);

  // 切到乙卡：B 带0 被挂起，期间画布必须立即清空、保存键必须禁用
  await page.selectOption('#card', 'B');
  await page.waitForTimeout(150);
  const locked = await page.evaluate(() => ({
    paper: document.getElementById('paper').dataset.paper || null,
    saveDisabled: document.getElementById('save').disabled,
    verdictDisabled: document.getElementById('verdict').disabled,
    status: document.getElementById('status').textContent,
  }));
  console.log('  B 带挂起期间界面:', JSON.stringify(locked));
  check('切换后旧纸面立即撤下且禁止确认', locked.paper === null && locked.saveDisabled === true && locked.verdictDisabled === true);

  // 放行后必须显示 B 的纸面，而不是残留 A
  held.forEach((r) => r());
  await waitOperable(page, 'B/r1/q1', 8000);
  const pixels = await page.evaluate(() => {
    const ctx = document.getElementById('paper').getContext('2d');
    const mean = (cx) => {
      const vals = [];
      for (let dy = -9; dy <= 9; dy += 1) for (let dx = -9; dx <= 9; dx += 1) {
        if (dx * dx + dy * dy <= 81) {
          const d = ctx.getImageData(cx + dx, 22 + dy, 1, 1).data;
          vals.push((d[0] + d[1] + d[2]) / 3);
        }
      }
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    };
    return [134, 230, 326, 422].map(mean);
  });
  console.log('  放行后 B/r1/q1 均值:', pixels.map((m) => m.toFixed(1)).join(', '));
  check('放行后显示的是乙卡双涂像素（A、C 深）', pixels[0] < 120 && pixels[2] < 120);

  // 上一题仍在下载时点下一题：挂起带1，q3→q5 再快速回 q3
  const held2 = [];
  await page.route('**/scans/A-r1-strip1.png', async (route) => {
    await new Promise((resolve) => held2.push(resolve));
    route.continue();
  });
  await page.selectOption('#card', 'A');
  await waitOperable(page, 'A/r1/q1', 8000);
  await page.selectOption('#question', '5');
  await page.waitForTimeout(120);
  await page.selectOption('#question', '3');
  const mid = await page.evaluate(() => ({
    paper: document.getElementById('paper').dataset.paper || null,
    saveDisabled: document.getElementById('save').disabled,
  }));
  console.log('  带1 挂起时 q5→q3 界面:', JSON.stringify(mid));
  check('下载未决期间不允许任何确认', mid.saveDisabled === true);
  held2.forEach((r) => r());
  await waitOperable(page, 'A/r1/q3', 8000);
  check('晚到的 q5 响应被丢弃，最终停在 q3 纸面', (await page.evaluate(() => document.getElementById('paper').dataset.paper)) === 'A/r1/q3');
  await context.close();
}

// —— 签认归属与重开证据 ——
async function signOffAndReopen(browser) {
  console.log('\n===== 签认钉住四要素，重开回到保存时纸面 =====');
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitOperable(page, 'A/r1/q1', 8000);
  await selectTarget(page, 'A', 'r1', 3);
  await waitOperable(page, 'A/r1/q3', 8000);
  await page.selectOption('#verdict', 'A');
  await page.click('#save');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('answer-sheet-desk:signoffs:v1') || '[]'));
  console.log('  签认台账:', JSON.stringify(stored));
  check('保存钉住卡号/修订/题号/判定', stored.length === 1 && stored[0].card === 'A' && stored[0].revision === 'r1' && stored[0].question === 3 && stored[0].verdict === 'A');

  // 再存一条乙卡双涂判定，确认同题覆盖与跨卡并存
  await selectTarget(page, 'B', 'r1', 1);
  await waitOperable(page, 'B/r1/q1', 8000);
  await page.selectOption('#verdict', 'double');
  await page.click('#save');

  await page.reload({ waitUntil: 'domcontentloaded' });
  const restored = await waitOperable(page, 'B/r1/q1', 8000);
  const sel = await page.evaluate(() => ({
    card: document.getElementById('card').value,
    revision: document.getElementById('revision').value,
    question: document.getElementById('question').value,
  }));
  const rows = await ledger(page);
  const netBytes = rows.filter((r) => r.source === 'network').reduce((s, r) => s + r.bytes, 0);
  console.log('  重开后选择:', JSON.stringify(sel), `纸面恢复 ${restored.toFixed(0)} ms，重开后网络图像 ${netBytes} B，来源:`, rows.map((r) => `${r.key}:${r.source}`).join(', '));
  check('重开回到最近一次保存的 B/r1/q1 纸面', sel.card === 'B' && sel.revision === 'r1' && Number(sel.question) === 1);
  check('重开证据全部来自 Cache API，零网络图像', netBytes === 0 && rows.length >= 1 && rows.every((r) => r.source === 'cache-api'));
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('answer-sheet-desk:signoffs:v1') || '[]'));
  check('两条签认跨卡保留', kept.length === 2);
  await context.close();
}

// —— 浅涂检查：4 倍 CPU 降速下的冷开/连续调节/换圈/跨版/参考缺失/原图保真 ——
function percentile(values, p) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
}

async function setSlider(page, value) {
  await page.evaluate((v) => {
    const el = document.getElementById('ink-level');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

async function inkReview(browser) {
  console.log('\n===== 浅涂检查：860×680 / 4 倍 CPU 降速验收 =====');
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  // 轮一：冷开只查一圈（默认 A/r1/q1 的 A 圈），正确指标与画面须在 1s 内可操作。
  const navStart = performance.now();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => {
      const score = document.getElementById('ink-score');
      const canvas = document.getElementById('ink-enhanced');
      return score && parseFloat(score.textContent) > 0 && canvas && canvas.width > 0;
    },
    { timeout: 5000 },
  );
  await page.waitForFunction(() => window.__INK_LEDGER__.previewFrames >= 1);
  const coldMs = performance.now() - navStart;
  const coldLedger = await page.evaluate(() => window.__INK_LEDGER__);
  const coldScores = await page.evaluate(() =>
    [0, 1, 2, 3].map((i) => parseFloat(document.querySelector(`#ink-circle-${i} em`).textContent)),
  );
  console.log(`  冷开可操作 ${coldMs.toFixed(0)} ms；四圈指标`, coldScores.map((v) => v.toFixed(1)).join(', '));
  console.log('  冷开台账:', JSON.stringify(coldLedger));
  check('冷开正确指标与画面 1s 内可操作', coldMs <= 1000, `${coldMs.toFixed(0)} ms`);
  check('冷开指标：B 位浅涂约 90，其余空白位 <40', coldScores[1] > 60 && coldScores[1] < 120 && coldScores.filter((_, i) => i !== 1).every((v) => v < 40), coldScores.join(','));
  check('冷开只重读一行源像素 24640', coldLedger.coldOpenSourcePixels === 24640 && coldLedger.totalSourcePixels === 24640 && coldLedger.sourceReadCount === 1);
  check('冷开保留四个圈的纸色测量', coldLedger.paperToneRetained === 4 && coldLedger.paperToneTotal === 4);

  // 轮二：同一圈连续调亮度 30 次。滑条只改显示，指标、源像素计数、纸色测量都不动。
  await page.click('#ink-circle-1'); // 切到浅涂 B 圈
  await page.waitForFunction(() => document.getElementById('ink-circle-1').classList.contains('ink-circle-active'));
  const scoreBefore = await page.textContent('#ink-score');
  const pixelBefore = await page.evaluate(() =>
    Array.from(document.getElementById('ink-enhanced').getContext('2d').getImageData(230, 22, 1, 1).data),
  );
  const frameCount0 = await page.evaluate(() => window.__INK_LEDGER__.frameTimes.length);
  for (let i = 0; i < 30; i += 1) {
    await setSlider(page, 40 + Math.floor((i * 130) / 29));
    await page.waitForFunction((n) => window.__INK_LEDGER__.previewFrames >= n, frameCount0 + i + 1, { timeout: 1500 }).catch(() => undefined);
  }
  await page.waitForTimeout(80);
  const frameTimes = await page.evaluate(() => window.__INK_LEDGER__.frameTimes);
  const sliderIntervals = frameTimes.slice(frameCount0).map((t, i, arr) => (i === 0 ? 0 : t - arr[i - 1])).slice(1);
  const p95 = percentile(sliderIntervals, 0.95);
  const scoreAfter = await page.textContent('#ink-score');
  const pixelAfter = await page.evaluate(() =>
    Array.from(document.getElementById('ink-enhanced').getContext('2d').getImageData(230, 22, 1, 1).data),
  );
  const sliderLedger = await page.evaluate(() => window.__INK_LEDGER__);
  console.log(`  30 次调亮度：刷新间隔 p95 ${p95.toFixed(1)} ms，最大 ${Math.max(...sliderIntervals).toFixed(1)} ms；指标 ${scoreBefore} → ${scoreAfter}`);
  check('连续调节有效画面刷新 p95 ≤140ms', p95 <= 140, `${p95.toFixed(1)} ms`);
  check('相同指标下调亮度画面确实改变', pixelBefore.some((v, i) => v !== pixelAfter[i]), `${pixelBefore.join(',')} vs ${pixelAfter.join(',')}`);
  check('滑条不改原图量出的指标', scoreBefore === scoreAfter, scoreAfter);
  check('调亮度不重读源像素', sliderLedger.totalSourcePixels === 24640 && sliderLedger.continuousSourcePixels === 0, String(sliderLedger.totalSourcePixels));
  check('调亮度不增减纸色测量', sliderLedger.paperToneRetained === 4 && sliderLedger.paperToneTotal === 4, String(sliderLedger.paperToneRetained));

  // 轮三：转查相邻四圈，每次须在 250ms 内正确呈现本圈指标与加亮。
  const switchMs = [];
  for (const i of [2, 3, 0, 1]) {
    const t0 = performance.now();
    await page.click(`#ink-circle-${i}`);
    await page.waitForFunction(
      (i) => {
        if (!document.querySelector(`#ink-circle-${i}`).classList.contains('ink-circle-active')) return false;
        const main = parseFloat(document.getElementById('ink-score')?.textContent ?? '');
        const mini = parseFloat(document.querySelector(`#ink-circle-${i} em`)?.textContent ?? '');
        return Number.isFinite(main) && Number.isFinite(mini) && Math.abs(main - mini) < 0.05;
      },
      i,
      { timeout: 1000 },
    );
    switchMs.push(performance.now() - t0);
  }
  console.log('  相邻四圈切换耗时(ms):', switchMs.map((v) => v.toFixed(0)).join(', '));
  check('换圈 250ms 内正确呈现', switchMs.every((v) => v <= 250), switchMs.map((v) => v.toFixed(0)).join(','));
  const ledgerAfterCircles = await page.evaluate(() => window.__INK_LEDGER__);
  check('同题换圈不重读源像素、不新增纸色测量', ledgerAfterCircles.totalSourcePixels === 24640 && ledgerAfterCircles.paperToneRetained === 4);

  // 轮四：切到同号另一版 A/r1 → A/r2，跨版指标应有明显差异，并新增一行源像素与四个纸色测量。
  const tRev = performance.now();
  await page.click('#ink-revision');
  await page.waitForFunction(() => document.getElementById('ink-panel')?.dataset.inkReady === 'A/r2/q1', { timeout: 3000 });
  const revMs = performance.now() - tRev;
  await page.click('#ink-circle-1');
  await page.waitForFunction(() => document.getElementById('ink-circle-1').classList.contains('ink-circle-active'));
  const r2Score = parseFloat(await page.textContent('#ink-score'));
  const revLedger = await page.evaluate(() => window.__INK_LEDGER__);
  console.log(`  跨版切换 ${revMs.toFixed(0)} ms；A/r2 q1 B 圈指标 ${r2Score.toFixed(1)}（r1 同圈浅涂 ${scoreAfter}）`);
  check('跨版切换 250ms 内呈现', revMs <= 250, `${revMs.toFixed(0)} ms`);
  check('跨版同号指标存在明显差异（r2 为深涂 >150）', r2Score > 150, String(r2Score));
  check('跨版重读一行新源像素（累计 49280）', revLedger.totalSourcePixels === 49280 && revLedger.continuousSourcePixels === 24640);
  check('跨版新增四个纸色测量（保留 8 个）', revLedger.paperToneRetained === 8 && revLedger.paperToneTotal === 8);

  // 参考缺失：两版末圈 q16 不生成指标、禁止保存，且不新增纸色测量。
  await page.selectOption('#card', 'A');
  await page.selectOption('#question', '16');
  await page.waitForSelector('[data-testid="ink-missing"]', { timeout: 3000 });
  const missing = await page.evaluate(() => ({
    warn: !!document.querySelector('[data-testid="ink-missing"]'),
    saveDisabled: document.getElementById('ink-save').disabled,
    sliderDisabled: document.getElementById('ink-level').disabled,
  }));
  const missingLedger = await page.evaluate(() => window.__INK_LEDGER__);
  console.log('  q16 参考缺失:', JSON.stringify(missing), '纸色测量保留', missingLedger.paperToneRetained);
  check('末圈参考缺失只可看原图、无指标且禁存', missing.warn && missing.saveDisabled && missing.sliderDisabled);
  check('参考缺失不产生纸色测量', missingLedger.paperToneRetained === 8);

  // 原图保真：左半原图与条带离屏重拼逐像素一致，检查动作没有改写样本原图。
  await page.selectOption('#question', '1');
  await page.waitForFunction(() => document.getElementById('ink-panel')?.dataset.inkReady === 'A/r2/q1');
  const fidelity = await page.evaluate(async () => {
    const res = await fetch('./scans/A-r2-strip0.png');
    const bm = await createImageBitmap(await res.blob());
    const off = document.createElement('canvas');
    off.width = 560;
    off.height = 44;
    off.getContext('2d').drawImage(bm, 0, 0);
    const ref = off.getContext('2d').getImageData(0, 0, 560, 44).data;
    const shown = document.getElementById('ink-original').getContext('2d').getImageData(0, 0, 560, 44).data;
    let mismatch = 0;
    for (let i = 0; i < ref.length; i += 4) {
      if (ref[i] !== shown[i] || ref[i + 1] !== shown[i + 1] || ref[i + 2] !== shown[i + 2]) mismatch += 1;
    }
    return mismatch;
  });
  check('左半原图与条带重拼逐像素一致（原图未被改写）', fidelity === 0, `${fidelity} 个差异像素`);

  // 证据保存：钉住圈号、纸质版本与当下指标。
  await page.selectOption('#revision', 'r1');
  await page.waitForFunction(() => document.getElementById('ink-panel')?.dataset.inkReady === 'A/r1/q1');
  await page.click('#ink-circle-1');
  await page.waitForFunction(() => document.getElementById('ink-circle-1').classList.contains('ink-circle-active'));
  const savedScore = parseFloat(await page.textContent('#ink-score'));
  await page.click('#ink-save');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('answer-sheet-desk:ink-evidence:v1') || '[]'));
  console.log('  浅涂证据:', JSON.stringify(stored[0]));
  check(
    '证据记录圈号/纸质版本/指标',
    stored.length === 1 && stored[0].card === 'A' && stored[0].revision === 'r1' && stored[0].question === 1 && stored[0].option === 1 && Math.abs(stored[0].score - savedScore) < 1e-9,
  );
  await context.close();
}

(async () => {
  const executablePath = findChrome();
  console.log(`Chromium：${executablePath}`);
  console.log(`限速：${THROUGHPUT / 1024} KiB/s，RTT ${LATENCY} ms，视口 ${VIEWPORT.width}×${VIEWPORT.height}`);
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    await inkReview(browser);
    await roundOne(browser);
    await roundTwo(browser);
    await pixelAudit(browser);
    await staleGuard(browser);
    await signOffAndReopen(browser);
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n===== 汇总：${results.length - failed.length}/${results.length} 通过 =====`);
  if (failed.length) {
    process.exitCode = 1;
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
