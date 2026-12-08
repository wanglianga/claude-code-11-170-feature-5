// 观察对照页：水杯正/背面 × 入库/交还 两个时期的损伤见证。
// 仅柜台会话按需动态加载（clerk.js 点击“打开观察对照”时 import）。
//
// 性能设计（对照旧版 900 个 path 元素）：
//   逻辑位置格仍是 30 行 × 30 列 = 900 个，原始观察标记 R31/R77 与坐标保持附件口径；
//   绘图区按 4×4 分块虚拟绘制——一个 SVG rect 代表整块 16 个位置，
//   冷开/换面/换时期后绘图区实际元素 ≤ 80 个（预算 100）。
//   局部更正只分裂含第 342 格的那一个块并撤掉该格，不重建整张图。
//
// 窄屏修复：旧版容器查询把 R31 按钮 translateX(56px)，(53,28) 处点击落到 svg 上打不开证据；
//   本页标记保持原始画布坐标且不做位移，另用事件委托 + 坐标容差兜底命中。
//
// 口径声明：缺图只表示未拍到；裂纹记录仅作观察见证，不能直接用于追责。

const SVG_NS = 'http://www.w3.org/2000/svg';
const ROWS = 30;
const COLS = 30;
const TILE = 4;                       // 每个实际 SVG 元素代表 4×4 个逻辑位置格
const VIEW_W = 215;                   // 与附件一致的 SVG 视口与固定尺寸
const VIEW_H = 155;
const SVG_OFFSET = 13;                // 与附件一致：SVG 在绘图区内的左/上偏移
const CANVAS_H = 190;                 // 附件绘图区高度
const CELL_W = 7;                     // 附件口径：x=(列)*7+3
const CELL_H = 5;                     // 附件口径：y=(行)*5+3
const MARKER_TOP = 12;                // 附件口径：标记按钮 top:12px
const HIT_TOLERANCE = 18;             // 坐标容差兜底（画布像素）
const AMENDED_CELL = 342;             // 从左上角逐行 1 起算的第 342 格
const AMENDED_INDEX = AMENDED_CELL - 1;
const AMENDED_ROW = Math.floor(AMENDED_INDEX / COLS);   // 11（第 12 行，0 起算）
const AMENDED_COL = AMENDED_INDEX % COLS;               // 11（第 12 列）

// 原始观察标记（与附件 dist/app.js 的 record 完全一致）。
const RECORDS = [
  { id: 'R31', x: 42, side: '正面', time: '交还', note: '新裂纹' },
  { id: 'R77', x: 91, side: '背面', time: '交还', note: '未拍到' },
];

const FACES = ['正面', '背面'];
const TIMES = ['入库', '交还'];

// 浏览器重写的图形描述量计量：渲染/局部更正期间统计 setAttribute 次数与描述字符。
const rewrite = { calls: 0, geometryChars: 0, allAttrChars: 0 };
function resetRewrite() {
  rewrite.calls = 0;
  rewrite.geometryChars = 0;
  rewrite.allAttrChars = 0;
}
function setAttr(el, name, value) {
  el.setAttribute(name, value);
  const text = String(value);
  rewrite.calls += 1;
  rewrite.allAttrChars += text.length;
  if (name === 'x' || name === 'y' || name === 'width' || name === 'height') {
    rewrite.geometryChars += text.length;
  }
}

// 计算当前视图需要的分块：普通视图 8×8=64 块覆盖 900 个逻辑位置；
// 正面交还更正视图把含第 342 格的块分裂为单格 rect 并跳过该格（64-1+15=78 块）。
function buildTiles(amended) {
  const tiles = [];
  for (let r0 = 0; r0 < ROWS; r0 += TILE) {
    for (let c0 = 0; c0 < COLS; c0 += TILE) {
      const r1 = Math.min(r0 + TILE, ROWS);
      const c1 = Math.min(c0 + TILE, COLS);
      const blockHoldsAmended = amended
        && r0 <= AMENDED_ROW && AMENDED_ROW < r1
        && c0 <= AMENDED_COL && AMENDED_COL < c1;
      if (blockHoldsAmended) {
        for (let r = r0; r < r1; r++) {
          for (let c = c0; c < c1; c++) {
            if (r === AMENDED_ROW && c === AMENDED_COL) continue;   // 撤掉第 342 格
            tiles.push({ r0: r, r1: r + 1, c0: c, c1: c + 1 });
          }
        }
      } else {
        tiles.push({ r0, r1, c0, c1 });
      }
    }
  }
  return tiles;
}

function tilePositions(tile) {
  return (tile.r1 - tile.r0) * (tile.c1 - tile.c0);
}

function isCorrectionView(face, time) {
  return face === '正面' && time === '交还';
}

export function mountObservation(host) {
  host.innerHTML =
    '<style>'
    + '#obs-panel{background:#f2f6fa;padding:14px;margin-top:12px}'
    + '#obs-panel button,#obs-panel select{font:inherit;margin:4px;padding:6px}'
    + '#obs-canvas{position:relative;height:' + CANVAS_H + 'px;background:#daeafa;'
    + 'border:1px solid #a4b3c6;overflow:hidden}'
    + '#obs-canvas svg{position:absolute;left:' + SVG_OFFSET + 'px;top:' + SVG_OFFSET
    + 'px;display:block}'
    + '#obs-canvas svg rect{fill:#526b80;opacity:.85}'
    + '#obs-canvas [data-annotation]{position:absolute;margin:0;padding:2px 6px;'
    + 'font:12px system-ui;line-height:1.4;z-index:2;min-width:34px;min-height:26px}'
    + '#obs-output{display:block;color:#173e73;min-height:1.4em;margin:8px 0}'
    + '#obs-note{color:#5a6b80;font-size:13px;margin:6px 0 0}'
    + '#obs-heading{font-weight:600;margin:8px 0}'
    + '</style>'
    + '<section id="obs-panel" aria-label="水杯外壁观察对照">'
    + '<h2>水杯外壁观察对照</h2>'
    + '<div class="obs-controls">'
    + '<label>图面 <select id="obs-face"><option>正面</option><option>背面</option></select></label>'
    + '<button id="obs-earlier" type="button">入库</button>'
    + '<button id="obs-later" type="button">交还</button>'
    + '<button id="obs-amend" type="button">更正局部观察格</button>'
    + '</div>'
    + '<p id="obs-heading"></p>'
    + '<div id="obs-canvas"></div>'
    + '<output id="obs-output"></output>'
    + '<p id="obs-note"></p>'
    + '</section>';

  const canvas = host.querySelector('#obs-canvas');
  const output = host.querySelector('#obs-output');
  const heading = host.querySelector('#obs-heading');
  const note = host.querySelector('#obs-note');
  const faceSelect = host.querySelector('#obs-face');
  const amendBtn = host.querySelector('#obs-amend');

  const state = { face: '正面', time: '入库', amended: false };
  const metrics = { draws: {}, amend: null };

  const currentMarks = () => RECORDS.filter((p) => p.side === state.face && p.time === state.time);
  const viewKey = () => state.face + '|' + state.time;

  function tileMetric(tile) {
    return {
      r0: tile.r0, r1: tile.r1, c0: tile.c0, c1: tile.c1, positions: tilePositions(tile),
    };
  }

  function snapshotMetrics(amendedNow, tiles, extra) {
    return {
      face: state.face,
      time: state.time,
      amended: amendedNow,
      tileCount: tiles.length,
      markerCount: currentMarks().length,
      drawnLogicalPositions: tiles.reduce((sum, t) => sum + tilePositions(t), 0),
      missingLogicalPositions: amendedNow ? [AMENDED_CELL] : [],
      canvasElementCount: canvas.querySelectorAll('*').length,
      setAttributeCalls: rewrite.calls,
      geometryDescriptorChars: rewrite.geometryChars,
      allAttributeChars: rewrite.allAttrChars,
      tiles: tiles.map(tileMetric),
      ...extra,
    };
  }

  // 一次 render 同时切换图面、时期、标记按钮与说明，避免各部分不同步。
  function render() {
    resetRewrite();
    canvas.replaceChildren();
    const amendedNow = state.amended && isCorrectionView(state.face, state.time);
    const tiles = buildTiles(amendedNow);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', String(VIEW_W));
    svg.setAttribute('height', String(VIEW_H));
    svg.setAttribute('viewBox', '0 0 ' + VIEW_W + ' ' + VIEW_H);
    svg.setAttribute('aria-label', '观察位置网格（30 行 30 列，共 900 个位置格）');

    // 30×30 单元格视觉晶格：全部竖线合并为一条 path、全部横线合并为一条 path，
    // 只用 2 个节点表达 900 个格的格线；分块 rect 仍承载“哪些位置已绘制/已撤掉”的真实状态。
    const gridLeft = 3;
    const gridTop = 3;
    const gridW = COLS * CELL_W;
    const gridH = ROWS * CELL_H;
    let verticals = '';
    for (let c = 0; c <= COLS; c++) {
      const x = gridLeft + c * CELL_W;
      verticals += 'M' + x + ' ' + gridTop + 'V' + (gridTop + gridH);
    }
    let horizontals = '';
    for (let r = 0; r <= ROWS; r++) {
      const y = gridTop + r * CELL_H;
      horizontals += 'M' + gridLeft + ' ' + y + 'H' + (gridLeft + gridW);
    }

    for (const tile of tiles) {
      const rect = document.createElementNS(SVG_NS, 'rect');
      setAttr(rect, 'data-r0', String(tile.r0));
      setAttr(rect, 'data-r1', String(tile.r1));
      setAttr(rect, 'data-c0', String(tile.c0));
      setAttr(rect, 'data-c1', String(tile.c1));
      setAttr(rect, 'x', String(tile.c0 * CELL_W + 3));
      setAttr(rect, 'y', String(tile.r0 * CELL_H + 3));
      setAttr(rect, 'width', String((tile.c1 - tile.c0) * CELL_W));
      setAttr(rect, 'height', String((tile.r1 - tile.r0) * CELL_H));
      svg.append(rect);
    }

    // 格线层置于分块之上：每个逻辑单元格都有统一描边；被撤掉的第 342 格无填充，
    // 呈现为浅底空格，与其余 899 个填充格形成对照。
    for (const d of [verticals, horizontals]) {
      const line = document.createElementNS(SVG_NS, 'path');
      line.setAttribute('d', d);
      line.setAttribute('fill', 'none');
      line.setAttribute('stroke', '#eef4fb');
      line.setAttribute('stroke-opacity', '0.7');
      line.setAttribute('stroke-width', '0.6');
      svg.append(line);
    }
    canvas.append(svg);

    // 标记保持附件原始画布坐标（R31=42、R77=91），不做任何窄屏位移。
    for (const point of currentMarks()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.annotation = point.id;
      button.dataset.face = point.side;
      button.dataset.time = point.time;
      button.dataset.note = point.note;
      button.style.left = point.x + 'px';
      button.style.top = MARKER_TOP + 'px';
      button.textContent = point.id;
      canvas.append(button);
    }

    heading.textContent = state.face + ' · ' + state.time
      + (amendedNow ? '（已局部更正：撤掉第 ' + AMENDED_CELL + ' 格）' : '');
    const marks = currentMarks();
    note.textContent = '本视图标记：'
      + (marks.length ? marks.map((p) => p.id + '（' + p.note + '）').join('、')
        : '无本期标记，点击绘图区任意位置提示未记录')
      + '。缺图只表示未拍到；裂纹记录仅作观察见证，不能直接用于追责。';
    output.textContent = '';

    metrics.draws[viewKey()] = snapshotMetrics(amendedNow, tiles);
  }

  function openRecord(button) {
    output.textContent = button.dataset.face + ' · ' + button.dataset.time
      + ' · ' + button.dataset.note;
  }

  // 事件委托：整个绘图区只挂一个监听；按钮外的点击按坐标容差兜底，
  // 保证窄屏下标记附近（含 53×28）始终能打开证据，其余位置提示未记录。
  canvas.addEventListener('click', (event) => {
    const direct = event.target.closest('[data-annotation]');
    if (direct) {
      openRecord(direct);
      return;
    }
    const cb = canvas.getBoundingClientRect();
    const px = event.clientX - cb.left;
    const py = event.clientY - cb.top;
    const fallback = currentMarks().find((point) => {
      const btn = canvas.querySelector('[data-annotation="' + point.id + '"]');
      if (!btn) return false;
      const b = btn.getBoundingClientRect();
      return px >= b.left - cb.left - HIT_TOLERANCE
        && px <= b.right - cb.left + HIT_TOLERANCE
        && py >= b.top - cb.top - HIT_TOLERANCE
        && py <= b.bottom - cb.top + HIT_TOLERANCE;
    });
    output.textContent = fallback
      ? fallback.side + ' · ' + fallback.time + ' · ' + fallback.note
      : '该位置未记录';
  });

  faceSelect.addEventListener('change', (event) => {
    state.face = event.target.value;
    render();
  });
  host.querySelector('#obs-earlier').addEventListener('click', () => {
    state.time = '入库';
    render();
  });
  host.querySelector('#obs-later').addEventListener('click', () => {
    state.time = '交还';
    render();
  });

  // 局部更正：只在正面交还图生效，仅替换含第 342 格的那一个块，其余元素不动。
  amendBtn.addEventListener('click', () => {
    if (!isCorrectionView(state.face, state.time)) {
      output.textContent = '局部更正只能在正面 · 交还图执行';
      return;
    }
    if (state.amended) {
      output.textContent = '本图已更正：第 ' + AMENDED_CELL + ' 格已撤掉';
      return;
    }
    state.amended = true;
    resetRewrite();

    const svg = canvas.querySelector('svg');
    const oldBlock = [...svg.querySelectorAll('rect')].find((rect) => {
      const r0 = Number(rect.dataset.r0);
      const r1 = Number(rect.dataset.r1);
      const c0 = Number(rect.dataset.c0);
      const c1 = Number(rect.dataset.c1);
      return r0 <= AMENDED_ROW && AMENDED_ROW < r1 && c0 <= AMENDED_COL && AMENDED_COL < c1;
    });

    // 只取分裂后的单格块（15 个），替换原来的 1 个 4×4 块。
    const replacement = buildTiles(true)
      .filter((t) => t.r1 - t.r0 === 1 && t.c1 - t.c0 === 1
        && t.r0 >= AMENDED_ROW - (TILE - 1) && t.r0 <= AMENDED_ROW
        && t.c0 >= AMENDED_COL - (TILE - 1) && t.c0 <= AMENDED_COL);
    const fresh = [];
    for (const tile of replacement) {
      const rect = document.createElementNS(SVG_NS, 'rect');
      setAttr(rect, 'data-r0', String(tile.r0));
      setAttr(rect, 'data-r1', String(tile.r1));
      setAttr(rect, 'data-c0', String(tile.c0));
      setAttr(rect, 'data-c1', String(tile.c1));
      setAttr(rect, 'x', String(tile.c0 * CELL_W + 3));
      setAttr(rect, 'y', String(tile.r0 * CELL_H + 3));
      setAttr(rect, 'width', String((tile.c1 - tile.c0) * CELL_W));
      setAttr(rect, 'height', String((tile.r1 - tile.r0) * CELL_H));
      fresh.push(rect);
    }
    oldBlock.replaceWith(...fresh);

    heading.textContent = state.face + ' · ' + state.time
      + '（已局部更正：撤掉第 ' + AMENDED_CELL + ' 格）';
    output.textContent = '已更正观察格：仅正面交还图撤掉第 ' + AMENDED_CELL + ' 格';

    const tilesAfter = buildTiles(true);
    metrics.amend = {
      removedTile: {
        r0: Number(oldBlock.dataset.r0), r1: Number(oldBlock.dataset.r1),
        c0: Number(oldBlock.dataset.c0), c1: Number(oldBlock.dataset.c1),
      },
      insertedTileCount: fresh.length,
      setAttributeCalls: rewrite.calls,
      geometryDescriptorChars: rewrite.geometryChars,
      allAttributeChars: rewrite.allAttrChars,
      canvasElementCount: canvas.querySelectorAll('*').length,
    };
    // 该视图的完整指标：保留更正前整图渲染量，另附本次局部重写量。
    const before = metrics.draws[viewKey()];
    metrics.draws[viewKey()] = snapshotMetrics(true, tilesAfter, {
      fullRenderBeforeAmend: before ? {
        setAttributeCalls: before.setAttributeCalls,
        geometryDescriptorChars: before.geometryDescriptorChars,
        allAttributeChars: before.allAttributeChars,
      } : null,
      amendRewrite: { ...metrics.amend },
    });
  });

  render();

  // 供浏览器验证脚本读取的权威状态与预算指标。
  window.__obs = {
    state,
    metrics,
    constants: {
      ROWS, COLS, TILE, VIEW_W, VIEW_H, SVG_OFFSET, CANVAS_H,
      AMENDED_CELL, AMENDED_ROW, AMENDED_COL, RECORDS, FACES, TIMES,
    },
    render,
  };
}
