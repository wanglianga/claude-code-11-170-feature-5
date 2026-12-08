// 观察对照页浏览器验证：真实 Chromium、390×844 视口、空缓存、no-store。
// 用法: node tools/verify-observation.mjs [dist目录] [serve.py 路径]
// 产出: verification/observation.har + verification/observation-summary.json；任一断言失败退出码非零。
//
// 覆盖题面：
//   冷开/换面/换时期绘图区实际元素 ≤ 100；更正前四视图各完整绘制 900 个逻辑位置格；
//   正面入库点 R31 位置=未记录，正面交还同位置打开“新裂纹”；背面无 R31，R77=未拍到；
//   局部更正只撤正面交还第 342 格（第 12 行第 12 列），其余三视图仍 900 格；
//   更正后 R31、R77 两份观察仍可打开；记录各视图位置数/元素数/图形描述重写量。
import path from 'node:path';
import fs from 'node:fs';
import {
  loadPlaywright, startServer, attachRequestLog, newHarContext, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || path.join(repoRoot(), 'dist');
const SERVE = process.argv[3] || path.join(repoRoot(), 'serve.py');
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORT = { width: 390, height: 844 };
const ELEMENT_BUDGET = 100;
const R31_POINT = { x: 53, y: 28 };        // 附件复现入口：R31 可核位置在绘图区左上边相对 53×28

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [SERVE, DIST], path.dirname(SERVE));
console.log('revised site at', server.url);

const browser = await chromium.launch();
const assertions = [];
const check = (name, ok, detail) => {
  assertions.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const context = await newHarContext(browser, path.join(OUT, 'observation.har'));
await context.addInitScript(() => sessionStorage.setItem('user', 'clerk'));
const page = await context.newPage();
await page.setViewportSize(VIEWPORT);
const reqs = [];
attachRequestLog(page, reqs);

await page.goto(server.url + '/clerk.html', { waitUntil: 'load' });
await page.waitForFunction(() => document.querySelector('output')?.textContent?.startsWith('LF-014'));

// 观察模块必须按需加载：冷开柜台时尚未请求 observation.js
check('柜台冷开不加载观察模块', !reqs.some((q) => q.url.endsWith('observation.js')),
  reqs.map((q) => new URL(q.url).pathname).join(','));
await page.click('#obs');
await page.waitForSelector('#obs-canvas');
await page.waitForFunction(() => window.__obs?.metrics);
check('点击后才请求 observation.js', reqs.some((q) => q.url.endsWith('observation.js')), '');

// 在绘图区挂独立 MutationObserver，计量每次切换浏览器实际重写的节点与属性量。
await page.evaluate(() => {
  window.__mut = { log: [] };
  new MutationObserver((muts) => {
    for (const m of muts) {
      window.__mut.log.push({
        type: m.type,
        added: m.addedNodes.length,
        removed: m.removedNodes.length,
        attr: m.attributeName || null,
      });
    }
  }).observe(document.querySelector('#obs-canvas'), { subtree: true, childList: true, attributes: true });
});

const canvasBox = () => page.evaluate(() => {
  const r = document.querySelector('#obs-canvas').getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
});
const outputText = () => page.textContent('#obs-output');
const viewMetric = (key) => page.evaluate((k) => window.__obs.metrics.draws[k], key);
const allMetrics = () => page.evaluate(() => window.__obs.metrics);
const resetMut = () => page.evaluate(() => { window.__mut.log = []; });
const mutSummary = () => page.evaluate(() => {
  const log = window.__mut.log;
  return {
    mutations: log.length,
    nodesAdded: log.reduce((a, m) => a + m.added, 0),
    nodesRemoved: log.reduce((a, m) => a + m.removed, 0),
    attributeChanges: log.filter((m) => m.type === 'attributes').length,
  };
});
const htmlSize = () => page.evaluate(() => document.querySelector('#obs-canvas').outerHTML.length);

async function switchView(face, time) {
  resetMut();
  const before = await htmlSize();
  await page.selectOption('#obs-face', face);
  if (time === '入库') await page.click('#obs-earlier');
  else await page.click('#obs-later');
  await page.waitForFunction(([f, t]) => window.__obs.state.face === f && window.__obs.state.time === t,
    [face, time]);
  return { mutations: await mutSummary(), htmlBefore: before, htmlAfter: await htmlSize() };
}

// 逻辑格覆盖校验：分块并集是否恰好等于期望集合（900 格或缺第 342 格）。
function coverageOf(metric) {
  const seen = new Set();
  for (const t of metric.tiles) {
    for (let r = t.r0; r < t.r1; r++) {
      for (let c = t.c0; c < t.c1; c++) seen.add(r * 30 + c);
    }
  }
  return seen;
}

const report = {
  viewport: VIEWPORT,
  elementBudget: ELEMENT_BUDGET,
  views: {},
  clicks: [],
  transitions: [],
  amend: null,
};

// ---- 更正前：依次走四个视图，记录位置数/元素数/图形描述重写量 ----
const VIEWS = [
  { face: '正面', time: '入库', key: '正面|入库', marker: 0 },
  { face: '正面', time: '交还', key: '正面|交还', marker: 1 },
  { face: '背面', time: '入库', key: '背面|入库', marker: 0 },
  { face: '背面', time: '交还', key: '背面|交还', marker: 1 },
];

// 冷开即正面入库：记录首屏（MutationObserver 挂载前的首绘以模块内计量为准）
const cold = await viewMetric('正面|入库');
report.views['正面|入库'] = { phase: 'cold-open', ...cold };
check('冷开视口为 390×844', (await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))).w === 390
  && (await page.evaluate(() => ({ h: innerHeight }))).h === 844, '390×844');
check('冷开逻辑位置完整 900 格', cold.drawnLogicalPositions === 900
  && cold.tileCount === 64 && coverageOf(cold).size === 900,
  `positions=${cold.drawnLogicalPositions}, tiles=${cold.tileCount}`);
check('冷开绘图区实际元素 ≤ 100', cold.canvasElementCount <= ELEMENT_BUDGET,
  `${cold.canvasElementCount} 个实际元素`);

// 正面入库：点击 R31 对应位置（53,28）应为未记录
{
  const box = await canvasBox();
  await page.mouse.click(box.left + R31_POINT.x, box.top + R31_POINT.y);
  const text = await outputText();
  report.clicks.push({ view: '正面|入库', point: R31_POINT, output: text });
  check('正面入库点 R31 位置为未记录', text === '该位置未记录', text);
  const hit = await page.evaluate((p) => {
    const r = document.querySelector('#obs-canvas').getBoundingClientRect();
    const el = document.elementFromPoint(r.left + p.x, r.top + p.y);
    return el ? (el.dataset.annotation || el.tagName) : null;
  }, R31_POINT);
  check('正面入库该位置无标记按钮', hit !== 'R31', `命中 ${hit}`);
}

// 切到正面交还：同位置应打开新裂纹
{
  const t = await switchView('正面', '交还');
  report.transitions.push({ to: '正面|交还', ...t });
  const m = await viewMetric('正面|交还');
  report.views['正面|交还'] = { phase: 'before-amend', ...m };
  check('换时期后仍完整 900 格', m.drawnLogicalPositions === 900 && coverageOf(m).size === 900,
    `positions=${m.drawnLogicalPositions}`);
  check('换时期绘图区元素 ≤ 100', m.canvasElementCount <= ELEMENT_BUDGET, `${m.canvasElementCount} 个`);
  check('正面交还出现 R31 标记', (await page.$$('[data-annotation="R31"]')).length === 1, '');

  const box = await canvasBox();
  const hit = await page.evaluate((p) => {
    const r = document.querySelector('#obs-canvas').getBoundingClientRect();
    const el = document.elementFromPoint(r.left + p.x, r.top + p.y);
    return el ? (el.dataset.annotation || el.tagName) : null;
  }, R31_POINT);
  check('窄屏 53×28 直接命中 R31 按钮（旧版此处被位移移走）', hit === 'R31', `命中 ${hit}`);
  await page.mouse.click(box.left + R31_POINT.x, box.top + R31_POINT.y);
  const text = await outputText();
  report.clicks.push({ view: '正面|交还', point: R31_POINT, output: text });
  check('正面交还点 R31 打开新裂纹', text === '正面 · 交还 · 新裂纹', text);
}

// 背面入库：无标记，900 格
{
  const t = await switchView('背面', '入库');
  report.transitions.push({ to: '背面|入库', ...t });
  const m = await viewMetric('背面|入库');
  report.views['背面|入库'] = { phase: 'before-amend', ...m };
  check('背面入库完整 900 格', m.drawnLogicalPositions === 900 && coverageOf(m).size === 900, '');
  check('换面绘图区元素 ≤ 100', m.canvasElementCount <= ELEMENT_BUDGET, `${m.canvasElementCount} 个`);
  check('背面不显示 R31', (await page.$$('[data-annotation="R31"]')).length === 0, '');
  const box = await canvasBox();
  await page.mouse.click(box.left + R31_POINT.x, box.top + R31_POINT.y);
  const text = await outputText();
  report.clicks.push({ view: '背面|入库', point: R31_POINT, output: text });
  check('背面点 R31 位置为未记录', text === '该位置未记录', text);
}

// 背面交还：R77 未拍到
{
  const t = await switchView('背面', '交还');
  report.transitions.push({ to: '背面|交还', ...t });
  const m = await viewMetric('背面|交还');
  report.views['背面|交还'] = { phase: 'before-amend', ...m };
  check('背面交还完整 900 格', m.drawnLogicalPositions === 900 && coverageOf(m).size === 900, '');
  check('背面交还绘图区元素 ≤ 100', m.canvasElementCount <= ELEMENT_BUDGET, `${m.canvasElementCount} 个`);
  check('背面仍不显示 R31', (await page.$$('[data-annotation="R31"]')).length === 0, '');
  check('背面交还显示 R77', (await page.$$('[data-annotation="R77"]')).length === 1, '');
  await page.click('[data-annotation="R77"]');
  const text = await outputText();
  report.clicks.push({ view: '背面|交还', point: 'R77 按钮', output: text });
  check('R77 说明未拍到', text === '背面 · 交还 · 未拍到', text);
}

// 更正前预算汇总：四视图元素数与描述量
{
  const metrics = await allMetrics();
  const counts = Object.values(metrics.draws).map((d) => d.canvasElementCount);
  report.beforeAmendBudget = {
    canvasElementCounts: Object.fromEntries(Object.entries(metrics.draws).map(([k, d]) => [k, d.canvasElementCount])),
    geometryDescriptorChars: Object.fromEntries(Object.entries(metrics.draws).map(([k, d]) => [k, d.geometryDescriptorChars])),
    setAttributeCalls: Object.fromEntries(Object.entries(metrics.draws).map(([k, d]) => [k, d.setAttributeCalls])),
  };
  check('更正前所有视图元素 ≤ 100', counts.every((n) => n <= ELEMENT_BUDGET), counts.join(','));
  check('更正前每视图 900 格', Object.values(metrics.draws).every((d) => d.drawnLogicalPositions === 900), '');
}

// 非更正视图执行更正应被拒绝
{
  await switchView('正面', '入库');
  await page.click('#obs-amend');
  const text = await outputText();
  check('非正面交还视图拒绝更正', text.includes('只能在正面 · 交还图执行'), text);
  const m = await viewMetric('正面|入库');
  check('拒绝更正后正面入库仍 900 格', m.drawnLogicalPositions === 900, '');
}

// ---- 回到正面交还执行一次局部更正：只撤第 342 格 ----
await switchView('正面', '交还');
{
  const constants = await page.evaluate(() => window.__obs.constants);
  check('第 342 格 = 第 12 行第 12 列（0 起算 11/11）',
    constants.AMENDED_CELL === 342 && constants.AMENDED_ROW === 11 && constants.AMENDED_COL === 11,
    `row=${constants.AMENDED_ROW}, col=${constants.AMENDED_COL}`);
  resetMut();
  await page.click('#obs-amend');
  await page.waitForFunction(() => window.__obs.metrics.amend);
  const metrics = await allMetrics();
  const m = metrics.draws['正面|交还'];
  report.amend = metrics.amend;
  report.views['正面|交还'].afterAmend = m;
  report.amendMutations = await mutSummary();

  check('更正分裂块为 4×4（行 8-11、列 8-11）',
    metrics.amend.removedTile.r0 === 8 && metrics.amend.removedTile.r1 === 12
    && metrics.amend.removedTile.c0 === 8 && metrics.amend.removedTile.c1 === 12,
    JSON.stringify(metrics.amend.removedTile));
  check('更正插入 15 个单格块', metrics.amend.insertedTileCount === 15,
    String(metrics.amend.insertedTileCount));
  check('更正后正面交还只少第 342 格（899 格）', m.drawnLogicalPositions === 899
    && JSON.stringify(m.missingLogicalPositions) === '[342]',
    `positions=${m.drawnLogicalPositions}, missing=${m.missingLogicalPositions}`);
  const covered = coverageOf(m);
  check('分块并集恰好缺索引 341', covered.size === 899 && !covered.has(341),
    `covered=${covered.size}`);
  check('更正后绘图区元素 ≤ 100', m.canvasElementCount <= ELEMENT_BUDGET,
    `${m.canvasElementCount} 个实际元素`);
  check('更正为局部重写（仅 15 块的属性量，远小于整图 64 块）',
    metrics.amend.setAttributeCalls < m.fullRenderBeforeAmend.setAttributeCalls,
    `local=${metrics.amend.setAttributeCalls} vs full=${m.fullRenderBeforeAmend.setAttributeCalls}`);
}

// ---- 其余三视图各保留 900 格，切回正面交还仍只少第 342 格 ----
for (const v of [
  { face: '正面', time: '入库', key: '正面|入库' },
  { face: '背面', time: '入库', key: '背面|入库' },
  { face: '背面', time: '交还', key: '背面|交还' },
]) {
  const t = await switchView(v.face, v.time);
  report.transitions.push({ to: v.key, afterAmend: true, ...t });
  const m = await viewMetric(v.key);
  report.views[v.key].afterAmendVisit = m;
  check(`${v.key} 更正后仍 900 格`, m.drawnLogicalPositions === 900
    && m.missingLogicalPositions.length === 0 && coverageOf(m).size === 900,
    `positions=${m.drawnLogicalPositions}`);
  check(`${v.key} 元素 ≤ 100`, m.canvasElementCount <= ELEMENT_BUDGET, `${m.canvasElementCount} 个`);
}
{
  const t = await switchView('正面', '交还');
  report.transitions.push({ to: '正面|交还', returnAfterAmend: true, ...t });
  const m = await viewMetric('正面|交还');
  check('切回正面交还仍只少第 342 格', m.drawnLogicalPositions === 899
    && JSON.stringify(m.missingLogicalPositions) === '[342]' && m.tileCount === 78,
    `positions=${m.drawnLogicalPositions}, tiles=${m.tileCount}`);
  check('切回后元素 ≤ 100', m.canvasElementCount <= ELEMENT_BUDGET, `${m.canvasElementCount} 个`);
}

// ---- 更正后再次点击 R31，并切到背面交还复核 R77，两份观察仍能打开 ----
{
  const box = await canvasBox();
  await page.mouse.click(box.left + R31_POINT.x, box.top + R31_POINT.y);
  const r31 = await outputText();
  report.clicks.push({ view: '正面|交还(已更正)', point: R31_POINT, output: r31 });
  check('更正后 R31 仍可打开新裂纹', r31 === '正面 · 交还 · 新裂纹', r31);

  await switchView('背面', '交还');
  await page.click('[data-annotation="R77"]');
  const r77 = await outputText();
  report.clicks.push({ view: '背面|交还(复核)', point: 'R77 按钮', output: r77 });
  check('复核 R77 仍说明未拍到', r77 === '背面 · 交还 · 未拍到', r77);
}

// ---- 汇总预算与描述量 ----
const finalMetrics = await allMetrics();
report.finalDraws = finalMetrics.draws;
report.amendMetric = finalMetrics.amend;
const allCounts = Object.values(finalMetrics.draws).map((d) => d.canvasElementCount);
check('全程绘图区实际元素 ≤ 100', Math.max(...allCounts) <= ELEMENT_BUDGET,
  `max=${Math.max(...allCounts)}`);

await context.close();
await browser.close();
server.proc.kill('SIGTERM');

report.assertions = assertions;
report.allPassed = assertions.every((a) => a.ok);
fs.writeFileSync(path.join(OUT, 'observation-summary.json'), JSON.stringify(report, null, 2));
console.log(`\n断言 ${assertions.filter((a) => a.ok).length}/${assertions.length} 通过`);
console.log('summary ->', path.join(OUT, 'observation-summary.json'));
process.exitCode = report.allPassed ? 0 : 1;
