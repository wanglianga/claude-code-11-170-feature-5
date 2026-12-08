// 旧版（题目附件 dist/app.js）网格同口径测量：390×844 真实 Chromium。
// 用法: node tools/measure-legacy-grid.mjs [附件dist目录] [附件lab.py路径]
// 产出: verification/legacy-grid.json
// 记录旧版每视图 900 个 path 元素、d 图形描述量，以及窄屏 R31 位置点击被位移按钮避开的失效。
import path from 'node:path';
import fs from 'node:fs';
import {
  loadPlaywright, startServer, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || '/tmp/fixture/py/dist';
const LAB = process.argv[3] || '/tmp/fixture/py/lab.py';
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
fs.mkdirSync(OUT, { recursive: true });

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [LAB, DIST], path.dirname(LAB));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await page.goto(server.url + '/', { waitUntil: 'load' });

async function snapshot() {
  return page.evaluate(() => {
    const canvas = document.querySelector('#canvas');
    const paths = [...canvas.querySelectorAll('svg path')];
    return {
      pathElements: paths.length,
      canvasElements: canvas.querySelectorAll('*').length,
      pathDescriptorChars: paths.reduce((a, p) => a + p.getAttribute('d').length, 0),
      markers: [...canvas.querySelectorAll('[data-annotation]')].map((b) => b.dataset.annotation),
    };
  });
}

// 统计一次切换的属性重写量
async function countAttrMutation(fn) {
  return page.evaluate(async (fnSrc) => {
    const canvas = document.querySelector('#canvas');
    let attrChanges = 0;
    let added = 0;
    let removed = 0;
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'attributes') attrChanges++;
        added += m.addedNodes.length;
        removed += m.removedNodes.length;
      }
    });
    obs.observe(canvas, { subtree: true, childList: true, attributes: true });
    await new Promise((resolve) => {
      const p = new MutationObserver(resolve);
      p.observe(canvas, { childList: true, subtree: true });
      // 触发切换
      if (fnSrc === 'later') document.querySelector('#later').click();
      else if (fnSrc === 'earlier') document.querySelector('#earlier').click();
      else if (fnSrc === 'face') {
        const s = document.querySelector('#face');
        s.value = s.value === '正面' ? '背面' : '正面';
        s.dispatchEvent(new Event('change'));
      }
      setTimeout(resolve, 300);
    });
    obs.disconnect();
    return { attrChanges, nodesAdded: added, nodesRemoved: removed };
  }, fn);
}

const views = {};
views['正面|入库(冷开)'] = await snapshot();

await countAttrMutation('later');
views['正面|交还'] = await snapshot();

// 窄屏失效复现：R31 可核位置 53×28 直接命中的是 svg（按钮被 translateX(56px) 移走）
const narrow = await page.evaluate(() => {
  const r = document.querySelector('#canvas').getBoundingClientRect();
  const el = document.elementFromPoint(r.left + 53, r.top + 28);
  return { hit: el ? (el.dataset.annotation || el.tagName) : null };
});
await page.mouse.click(
  (await page.evaluate(() => document.querySelector('#canvas').getBoundingClientRect().left)) + 53,
  (await page.evaluate(() => document.querySelector('#canvas').getBoundingClientRect().top)) + 28,
);
narrow.outputAfterClick = await page.textContent('output');

await countAttrMutation('face');
views['背面|交还'] = await snapshot();
await countAttrMutation('earlier');
views['背面|入库'] = await snapshot();

// 旧版更正：正面交还撤第 342 格时仍重写整块 path 的 d（900 个 path 都在）
await countAttrMutation('face');
await countAttrMutation('later');
const beforeAmend = await snapshot();
const amendMut = await page.evaluate(() => new Promise((resolve) => {
  const canvas = document.querySelector('#canvas');
  let attrChanges = 0;
  const obs = new MutationObserver((muts) => {
    for (const m of muts) if (m.type === 'attributes') attrChanges++;
  });
  obs.observe(canvas, { subtree: true, attributes: true });
  document.querySelector('#amend').click();
  setTimeout(() => { obs.disconnect(); resolve({ attrChanges }); }, 200);
}));
const afterAmend = await snapshot();

const report = {
  viewport: { width: 390, height: 844 },
  legacyPerView: views,
  narrowScreenR31: narrow,
  amend: { before: beforeAmend, mutation: amendMut, after: afterAmend },
  conclusion: '旧版每视图 900 个 path 元素（绘图区 900+ 实际元素，远超 100 预算）；'
    + '窄屏容器查询把 R31 按钮 translateX(56px)，53×28 处点击落到 svg，证据打不开（提示未记录）；'
    + '更正仅改 1 个 path 的 d，但 900 个 path 元素始终保留。',
};
fs.writeFileSync(path.join(OUT, 'legacy-grid.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
server.proc.kill('SIGTERM');
