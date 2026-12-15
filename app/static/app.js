'use strict';

/* ---------- small helpers ---------- */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app');
let handlers = {};          // data-act handlers for the current page
let cleanups = [];          // timers/observers to stop when the page changes
let settings = { simulation_enabled: false };

async function api(method, url, body) {
  const options = { method, headers: {} };
  if (body !== undefined) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
  const response = await fetch(url, options);
  if (response.status === 401) { location.href = '/login'; throw new Error('Please sign in again'); }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(errorText(data) || `${response.status} ${response.statusText}`);
  return data;
}

function errorText(data) {
  const detail = data && data.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) return detail.map((e) => String(e.msg || '').replace(/^Value error, /, '')).join(' · ');
  return '';
}

function toast(message, kind = 'info', ms = 4500) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

async function act(button, fn) {
  const label = button && button.innerHTML;
  if (button) { button.disabled = true; }
  try { return await fn(); }
  catch (error) { toast(error.message, 'error', 8000); }
  finally { if (button && button.isConnected) { button.disabled = false; button.innerHTML = label; } }
}

function ago(iso) {
  if (!iso) return '';
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 50) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return new Date(iso).toLocaleString();
}

function crumbs(parts) {
  $('#crumbs').innerHTML = parts.map(([label, href]) => href ? `<a href="${href}">${esc(label)}</a>` : `<span>${esc(label)}</span>`).join('<span>›</span>');
}

function every(ms, fn) { const id = setInterval(fn, ms); cleanups.push(() => clearInterval(id)); }

app.addEventListener('click', (event) => {
  const target = event.target.closest('[data-act]');
  if (target && handlers[target.dataset.act]) { event.preventDefault(); handlers[target.dataset.act](target, event); }
});

/* ---------- icons (inline SVG, drawn with the current text colour) ---------- */
const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  alert: '<path d="M12 3.5l9 16H3z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/>',
  target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  layers: '<rect x="3" y="3" width="12" height="12" rx="2"/><rect x="9" y="9" width="12" height="12" rx="2"/>',
  ban: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  wand: '<path d="M4 20L14.5 9.5"/><path d="M16 3v3M19.5 4.5l-2 2M21 9h-3M13 6.5l1 1"/>',
  camera: '<path d="M3 8.5h3.5L8.5 5.5h7l2 3H21V19H3z"/><circle cx="12" cy="13.5" r="3.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
  lamp: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>',
  moon: '<path d="M19.5 14.5A7.5 7.5 0 1 1 9.5 4.5a6 6 0 0 0 10 10z"/>',
  up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>',
  left: '<path d="M15 6l-6 6 6 6"/>', right: '<path d="M9 6l6 6-6 6"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

/* ---------- modals ---------- */
function openModal(html, { narrow = false } = {}) {
  const root = document.createElement('div');
  root.className = 'modal-backdrop';
  root.innerHTML = `<div class="modal ${narrow ? 'narrow' : ''}" role="dialog">${html}</div>`;
  $('#modal-root').append(root);
  const close = () => { root.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  root.addEventListener('mousedown', (e) => { if (e.target === root) close(); });
  $$('[data-close]', root).forEach((b) => b.addEventListener('click', close));
  return { el: root, close };
}

function confirmBox(title, text, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    const m = openModal(`<header><h2>${esc(title)}</h2></header><p>${text}</p>
      <footer><button data-close>Cancel</button><button class="${danger ? 'danger' : 'primary'}" id="ok">${esc(okLabel)}</button></footer>`, { narrow: true });
    $('#ok', m.el).onclick = () => { m.close(); resolve(true); };
    $$('[data-close]', m.el).forEach((b) => b.addEventListener('click', () => resolve(false)));
  });
}

function askText(title, value, okLabel = 'Save') {
  return new Promise((resolve) => {
    const m = openModal(`<header><h2>${esc(title)}</h2></header><input id="value" value="${esc(value)}" style="width:100%">
      <footer><button data-close>Cancel</button><button class="primary" id="ok">${esc(okLabel)}</button></footer>`, { narrow: true });
    const input = $('#value', m.el); input.focus(); input.select();
    const done = () => { m.close(); resolve(input.value.trim() || null); };
    $('#ok', m.el).onclick = done;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); });
  });
}

/* ---------- image viewer with overlay ---------- */
const GRID = { cols: 16, rows: 9 };

function createViewer(container) {
  const v = {
    img: null, canvas: null, natural: [16, 9], ghost: null, ghostAlpha: 0, ghostOffset: [0, 0], ghostMode: 'source-over',
    boxes: [], ignore: [], overlay: [], showGrid: false, arrow: null, onClick: null, onDrag: null, onPaint: null,
  };
  container.classList.add('viewer');
  container.innerHTML = '<div class="placeholder">No picture yet</div>';
  const resize = new ResizeObserver(() => v.draw());
  cleanups.push(() => resize.disconnect());

  v.load = (url) => new Promise((resolve, reject) => {
    const img = new Image();
    img.draggable = false;
    img.onload = () => {
      const canvas = v.canvas || document.createElement('canvas');
      container.querySelector('.placeholder')?.remove();
      if (v.img) v.img.replaceWith(img); else container.prepend(img);
      if (!v.canvas) { container.append(canvas); v.canvas = canvas; bindPointer(); }
      v.img = img; v.natural = [img.naturalWidth, img.naturalHeight];
      resize.observe(img); v.draw(); resolve();
    };
    img.onerror = () => reject(new Error('Could not load the picture'));
    img.src = url;
  });

  v.setGhost = (url) => new Promise((resolve) => {
    if (!url) { v.ghost = null; v.draw(); resolve(); return; }
    const g = new Image(); g.onload = () => { v.ghost = g; v.draw(); resolve(); }; g.onerror = () => resolve(); g.src = url;
  });

  v.draw = () => {
    if (!v.img || !v.canvas) return;
    const w = v.img.clientWidth, h = v.img.clientHeight, dpr = window.devicePixelRatio || 1;
    v.canvas.width = Math.round(w * dpr); v.canvas.height = Math.round(h * dpr);
    const ctx = v.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const s = w / v.natural[0];
    if (v.ghost && v.ghostAlpha > 0) {
      ctx.save();
      // The live picture is an <img> under the canvas; blend modes only see canvas pixels, so copy it in first.
      if (v.ghostMode !== 'source-over') ctx.drawImage(v.img, 0, 0, w, h);
      ctx.globalAlpha = v.ghostAlpha; ctx.globalCompositeOperation = v.ghostMode;
      ctx.drawImage(v.ghost, v.ghostOffset[0] * s, v.ghostOffset[1] * s, w, h); ctx.restore();
    }
    const cw = w / GRID.cols, ch = h / GRID.rows;
    const fillCells = (cells, color) => { ctx.fillStyle = color; cells.forEach((i) => { const r = Math.floor(i / GRID.cols), c = i % GRID.cols; ctx.fillRect(c * cw, r * ch, cw, ch); }); };
    fillCells(v.overlay, 'rgba(167,139,250,.28)');
    fillCells(v.ignore, 'rgba(255,107,107,.30)');
    if (v.showGrid) {
      ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 1; ctx.beginPath();
      for (let c = 1; c < GRID.cols; c++) { ctx.moveTo(c * cw, 0); ctx.lineTo(c * cw, h); }
      for (let r = 1; r < GRID.rows; r++) { ctx.moveTo(0, r * ch); ctx.lineTo(w, r * ch); }
      ctx.stroke();
    }
    for (const b of v.boxes) {
      ctx.save();
      ctx.strokeStyle = b.color; ctx.lineWidth = b.dashed ? 1.5 : 2.5; if (b.dashed) ctx.setLineDash([6, 4]);
      ctx.strokeRect(b.x * w, b.y * h, b.w * w, b.h * h);
      if (b.label) {
        ctx.setLineDash([]); ctx.font = '600 12px system-ui, sans-serif';
        const tw = ctx.measureText(b.label).width + 10, ty = Math.max(0, b.y * h - 18);
        ctx.fillStyle = b.color; ctx.fillRect(b.x * w, ty, tw, 18);
        ctx.fillStyle = '#0b1017'; ctx.fillText(b.label, b.x * w + 5, ty + 13);
      }
      ctx.restore();
    }
    if (v.arrow) {
      const [x1, y1, x2, y2] = [v.arrow[0] * w, v.arrow[1] * h, v.arrow[2] * w, v.arrow[3] * h];
      ctx.save(); ctx.strokeStyle = '#ffd166'; ctx.fillStyle = '#ffd166'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      const a = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x2 - 12 * Math.cos(a - .4), y2 - 12 * Math.sin(a - .4));
      ctx.lineTo(x2 - 12 * Math.cos(a + .4), y2 - 12 * Math.sin(a + .4)); ctx.closePath(); ctx.fill(); ctx.restore();
    }
  };

  function bindPointer() {
    let start = null, painting = null, moved = false;
    const norm = (e) => { const r = v.canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
    const cellAt = ([x, y]) => Math.min(GRID.rows - 1, Math.floor(y * GRID.rows)) * GRID.cols + Math.min(GRID.cols - 1, Math.floor(x * GRID.cols));
    v.canvas.addEventListener('pointerdown', (e) => {
      v.canvas.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY, offset: [...v.ghostOffset] }; moved = false;
      if (v.onPaint) {
        const cell = cellAt(norm(e)); painting = !v.ignore.includes(cell);
        v.ignore = painting ? [...v.ignore, cell] : v.ignore.filter((i) => i !== cell); v.draw();
      }
      if (v.onDrag) container.classList.add('dragging');
    });
    v.canvas.addEventListener('pointermove', (e) => {
      if (!start) return;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 3) moved = true;
      if (v.onPaint && painting !== null) {
        const cell = cellAt(norm(e));
        if (painting && !v.ignore.includes(cell)) { v.ignore = [...v.ignore, cell]; v.draw(); }
        if (!painting && v.ignore.includes(cell)) { v.ignore = v.ignore.filter((i) => i !== cell); v.draw(); }
      }
      if (v.onDrag) {
        const s = v.canvas.getBoundingClientRect().width / v.natural[0];
        v.ghostOffset = [start.offset[0] + (e.clientX - start.x) / s, start.offset[1] + (e.clientY - start.y) / s];
        v.draw(); v.onDrag(v.ghostOffset);
      }
    });
    v.canvas.addEventListener('pointerup', (e) => {
      if (!start) return;
      container.classList.remove('dragging');
      if (v.onPaint && painting !== null) v.onPaint(v.ignore);
      else if (!moved && v.onClick) v.onClick(...norm(e));
      start = null; painting = null;
    });
  }
  return v;
}

/* ---------- jobs ---------- */
function watchJob(cameraId, container, onFinished) {
  let stopped = false, wasRunning = false;
  cleanups.push(() => { stopped = true; });
  async function tick() {
    if (stopped) return;
    let job = null;
    try { job = await api('GET', `/api/cameras/${cameraId}/job`); } catch { /* keep polling */ }
    if (stopped) return;
    renderJob(container, job, cameraId);
    const running = job && job.state === 'running';
    if (wasRunning && !running && onFinished) onFinished(job);
    if (!wasRunning && running && onFinished) onFinished(null);
    wasRunning = running;
    setTimeout(tick, running ? 700 : 2500);
  }
  tick();
  return { kick: () => { wasRunning = true; } };
}

function renderJob(container, job, cameraId) {
  if (!container) return;
  const fresh = job && (job.state === 'running' || Date.now() - new Date(job.finished_at).getTime() < 5 * 60 * 1000);
  if (!fresh) { container.innerHTML = ''; return; }
  const title = job.kind === 'calibrate' ? 'Calibration' : 'Alignment';
  const states = { running: ['blue', 'Running'], done: ['green', 'Finished'], failed: ['red', 'Failed'], cancelled: ['yellow', 'Stopped'] };
  const [color, label] = states[job.state] || ['blue', job.state];
  const log = job.log.slice().reverse().map((l) => `<div>${esc(new Date(l.t).toLocaleTimeString())} · ${esc(l.text)}</div>`).join('');
  container.innerHTML = `<div class="job ${job.state}">
    <div class="row spread"><div class="row"><strong>${title}</strong><span class="chip ${color}">${label}</span></div>
      ${job.state === 'running' ? `<button class="small" id="job-stop">Stop</button>` : ''}</div>
    <div class="progress"><div style="width:${Math.round(job.progress * 100)}%"></div></div>
    <div>${esc(job.message)}</div>
    <details><summary class="small muted">Details</summary><div class="job-log">${log}</div></details></div>`;
  const stop = $('#job-stop', container);
  if (stop) stop.onclick = () => act(stop, () => api('POST', `/api/cameras/${cameraId}/cancel`));
}

/* ---------- router ---------- */
const routes = [
  [/^#?\/?$/, () => renderHome()],
  [/^#\/add$/, () => renderAdd()],
  [/^#\/camera\/([\w-]+)$/, (m) => renderCamera(m[1])],
  [/^#\/preset\/([\w-]+)$/, (m) => renderPreset(m[1])],
];

async function route() {
  cleanups.forEach((fn) => fn()); cleanups = []; handlers = {};
  $('#modal-root').innerHTML = '';
  const hash = location.hash || '#/';
  for (const [pattern, view] of routes) {
    const match = hash.match(pattern);
    if (match) {
      try { await view(match); } catch (error) { app.innerHTML = `<div class="callout error">${esc(error.message)}</div><p><a href="#/">Back to cameras</a></p>`; }
      return;
    }
  }
  location.hash = '#/';
}
window.addEventListener('hashchange', route);

/* ---------- home ---------- */
async function renderHome() {
  crumbs([]);
  const cameras = await api('GET', '/api/cameras');
  if (!cameras.length) {
    app.innerHTML = `<div class="empty-state"><img class="empty-mark" src="/static/logo.svg" alt="">
      <h1>Keep your PTZ cameras on the exact spot</h1>
      <p class="muted">Add a camera, calibrate it once and save the exact view for each preset. From then on the app nudges
      the camera back onto that view every time Frigate (or you) calls the preset — by day, under street lamps and in infrared.</p>
      <a class="btn primary big" href="#/add">${icon('plus')}Add your first camera</a></div>`;
    return;
  }
  app.innerHTML = `<div class="page-head"><div><h1>Cameras</h1><p class="muted" id="home-summary"></p></div>
      <a class="btn primary" href="#/add">${icon('plus')}Add camera</a></div>
    <div class="cam-grid">${cameras.map(cameraCard).join('')}</div>`;

  const tones = {};
  const summary = () => {
    const values = Object.values(tones);
    const ok = values.filter((t) => t === 'ok').length, off = values.filter((t) => t === 'warn' || t === 'bad').length;
    $('#home-summary').textContent = [`${cameras.length} camera${cameras.length === 1 ? '' : 's'}`,
      ok ? `${ok} on target` : '', off ? `${off} need${off === 1 ? 's' : ''} attention` : ''].filter(Boolean).join(' · ');
  };
  summary();
  for (const camera of cameras) {
    const card = $(`.cam[data-id="${camera.id}"]`);
    const open = () => { location.hash = `#/camera/${camera.id}`; };
    card.addEventListener('click', (e) => { if (!e.target.closest('button, a')) open(); });
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === card) open(); });
    loadThumb($('.thumb', card), `/api/cameras/${camera.id}/snapshot?w=640&t=${Date.now()}`);
    homeAlignment(card, camera, (tone) => { tones[camera.id] = tone; summary(); });
  }
}

function cameraCard(c) {
  const meta = [
    c.calibration ? `<span class="meta">${icon('check')}Calibrated</span>` : `<span class="meta warn">${icon('alert')}Not calibrated</span>`,
    `<span class="meta ${c.presets_ready ? '' : 'warn'}">${c.presets_ready}/${c.presets_total} presets ready</span>`,
    `<span class="meta ${c.proxy_running ? '' : 'bad'}" title="Frigate connects to this port">Port ${c.proxy_port}${c.proxy_running ? '' : ' · stopped'}</span>`,
  ];
  return `<article class="cam" data-id="${c.id}" tabindex="0" aria-label="${esc(c.name)}">
    <div class="thumb"><img alt=""><div class="state"><span class="spinner"></span><span>Loading picture…</span></div></div>
    <div class="cam-body">
      <div class="cam-head"><h2>${esc(c.name)}</h2>${c.adapter_type === 'simulation' ? '<span class="tag">Simulated</span>' : ''}
        <button class="icon-btn" data-recheck title="Check again" aria-label="Check alignment again">${icon('refresh')}</button></div>
      <div class="readout"></div>
    </div>
    <footer class="cam-meta">${meta.join('')}</footer></article>`;
}

function loadThumb(thumb, url) {
  const img = $('img', thumb), state = $('.state', thumb);
  thumb.classList.remove('loaded');
  state.innerHTML = '<span class="spinner"></span><span>Loading picture…</span>';
  img.onload = () => thumb.classList.add('loaded');
  img.onerror = () => { state.innerHTML = '<span>No picture from the camera</span>'; };
  img.src = url;
}

const fmtPx = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Number(v)).toFixed(1)}`;

/* "How far off is it" readout on a home card: measures the live view against the preset the camera is at,
   offers a one-click correction when it is off, and follows the job that moves the camera. */
function homeAlignment(card, camera, onTone) {
  const box = $('.readout', card);
  let result = null, timer = null, alive = true, following = false;
  cleanups.push(() => { alive = false; clearTimeout(timer); });
  const refreshThumb = () => loadThumb($('.thumb', card), `/api/cameras/${camera.id}/snapshot?w=640&t=${Date.now()}`);
  const set = (tone, html) => { box.className = `readout${tone ? ` tone-${tone}` : ''}`; box.innerHTML = html; onTone(tone); };
  const sub = (text) => `<div class="readout-sub">${text}</div>`;

  async function check() {
    clearTimeout(timer);
    set('', '<div class="readout-line"><span class="spinner small"></span><span class="muted">Checking alignment…</span></div>');
    try { result = await api('GET', `/api/cameras/${camera.id}/alignment`); }
    catch (error) { result = { state: 'error', message: error.message }; }
    if (!alive) return;
    if (result.state === 'busy') follow(); else show();
  }

  // A job (alignment or calibration) is moving the camera: show its progress, then measure again.
  async function follow() {
    clearTimeout(timer);
    let job = null;
    try { job = await api('GET', `/api/cameras/${camera.id}/job`); } catch { /* try again below */ }
    if (!alive) return;
    if (!job || job.state === 'running') {
      following = true;
      set('busy', `<div class="readout-line"><span class="spinner small"></span><strong>${job && job.kind === 'calibrate' ? 'Calibrating' : 'Moving the camera'}…</strong></div>
        <div class="gauge"><div class="gauge-fill" style="width:${Math.round((job ? job.progress : 0) * 100)}%"></div></div>
        ${sub(esc(job ? job.message : 'Waiting for the camera'))}`);
      timer = setTimeout(follow, 1000);
      return;
    }
    if (following && job.state === 'failed') toast(`${camera.name}: ${job.message}`, 'error', 8000);
    following = false;
    refreshThumb();
    check();
  }

  async function correct(button, skipGoto) {
    await act(button, async () => {
      await api('POST', `/api/presets/${result.preset_id}/align`, { skip_goto: skipGoto });
      toast(skipGoto ? `Correcting ${camera.name}…` : `Sending ${camera.name} to “${result.preset_name}” and aligning…`);
      following = true; follow();
    });
  }

  function show() {
    const r = result;
    const compare = r.capture_url ? `<button class="small" data-compare>${icon('layers')}Compare</button>` : '';
    const fix = (label, skipGoto) => camera.calibration
      ? `<button class="small primary" data-fix="${skipGoto ? 'here' : 'preset'}">${icon('target')}${label}</button>`
      : `<a class="btn small" href="#/camera/${camera.id}">Calibrate first →</a>`;
    let tone = '', html = '', actions = '';
    if (r.state === 'measured') {
      const tol = r.tolerance_px;
      tone = r.within_tolerance ? 'ok' : !r.too_far && r.distance <= tol * 3 ? 'warn' : 'bad';
      const title = r.within_tolerance ? 'On target' : r.too_far ? 'Too far off to correct here' : 'Off target';
      const fill = Math.min(100, (r.distance / (tol * 4)) * 100);
      html = `<div class="readout-main"><span class="readout-value">${Number(r.distance).toFixed(1)}<small>px</small></span>
          <div class="readout-title"><strong>${title}</strong>${sub(`“${esc(r.preset_name)}”${r.last_called ? '' : ' (recognised)'} · tolerance ${tol} px`)}</div></div>
        <div class="gauge" title="Distance from the saved view. The mark is the tolerance."><div class="gauge-fill" style="width:${fill}%"></div><span class="gauge-tol"></span></div>
        ${sub(`${fmtPx(r.dx)} px horizontal · ${fmtPx(r.dy)} px vertical`)}`;
      // Within the safety limit the camera is corrected from where it is; beyond it, it is sent to the preset again.
      actions = tone === 'ok' ? compare : `${r.too_far ? fix('Re-send to preset', false) : fix('Correct now', true)}${compare}`;
    } else if (r.state === 'no_match') {
      tone = 'bad';
      html = `<div class="readout-line">${icon('alert')}<strong>View doesn’t match a saved view</strong></div>${sub(`Last preset: “${esc(r.preset_name)}”`)}`;
      actions = `${fix(`Send to “${esc(r.preset_name)}”`, false)}${compare}`;
    } else if (r.state === 'not_set_up') {
      html = `<div class="readout-line muted">No saved preset views yet</div>${sub('Save the exact view of a preset to see how far off the camera is.')}`;
      actions = `<a class="btn small" href="#/camera/${camera.id}">Set up presets →</a>`;
    } else {
      tone = 'bad';
      html = `<div class="readout-line">${icon('alert')}<strong>Couldn’t check alignment</strong></div>${sub(esc(r.message))}`;
      actions = '<button class="small" data-again>Try again</button>';
    }
    set(tone, `${html}${actions ? `<div class="readout-actions">${actions}</div>` : ''}`);
    $$('[data-fix]', box).forEach((b) => { b.onclick = () => correct(b, b.dataset.fix === 'here'); });
    const cmp = $('[data-compare]', box);
    if (cmp) cmp.onclick = () => openCompare(camera, r, { onAlign: () => { following = true; follow(); } });
    const again = $('[data-again]', box);
    if (again) again.onclick = () => { refreshThumb(); check(); };
  }

  $('[data-recheck]', card).onclick = () => { refreshThumb(); check(); };
  check();
}

/* Popup: the saved view of a preset laid over the current picture, with the measured offset. */
async function openCompare(camera, initial, { onAlign } = {}) {
  const presets = (camera.presets || []).filter((p) => p.setup !== 'needs_reference');
  let presetId = initial.preset_id || (presets[0] && presets[0].id);
  let alpha = 0.5, mode = 'source-over', preset = null, check = initial.capture_url ? initial : null;
  const m = openModal(`<header><h2>Preset vs current view · ${esc(camera.name)}</h2><button class="ghost icon-btn" data-close aria-label="Close">${icon('x')}</button></header>
    <div class="toolbar">
      <label class="inline small">Preset <select id="cmp-preset">${presets.map((p) => `<option value="${p.id}" ${p.id === presetId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <div class="seg" id="cmp-mode"><button data-m="source-over" class="on">Fade</button><button data-m="difference">Difference</button></div>
      <label class="inline small">Saved view <input type="range" id="cmp-alpha" min="0" max="0.9" step="0.05" value="${alpha}"></label>
      <button class="small" id="cmp-refresh">${icon('refresh')}Check again</button>
    </div>
    <div id="cmp-viewer"></div>
    <p id="cmp-legend" class="hint" style="margin-top:.6rem"></p>
    <footer style="justify-content:space-between"><a id="cmp-setup" href="#/preset/${presetId}">Open preset setup →</a>
      <div class="row"><button data-close>Close</button><button class="primary" id="cmp-align">Go + align</button></div></footer>`);
  const box = $('#cmp-viewer', m.el);
  const viewer = createViewer(box);
  $('.placeholder', box).innerHTML = '<span class="spinner"></span>';
  const veil = (on) => {
    $('.loading-veil', box)?.remove();
    if (on && viewer.img) box.insertAdjacentHTML('beforeend', '<div class="loading-veil"><span class="spinner"></span></div>');
  };

  async function measure() {
    veil(true); $('#cmp-legend', m.el).textContent = 'Taking a picture and measuring…';
    try { check = await api('POST', `/api/presets/${presetId}/check`); }
    catch (error) { veil(false); $('#cmp-legend', m.el).textContent = error.message; return; }
    await show();
  }

  async function show() {
    try {
      if (!preset || preset.id !== presetId) preset = await api('GET', `/api/presets/${presetId}`);
      const master = preset.reference_list.find((r) => r.is_master);
      await viewer.load(check.capture_url);
      if (master) await viewer.setGhost(master.image_url);
    } catch (error) { veil(false); $('#cmp-legend', m.el).textContent = error.message; return; }
    veil(false);
    viewer.ghostAlpha = alpha; viewer.ghostMode = mode; viewer.ghostOffset = [0, 0]; viewer.arrow = null;
    const measured = check.ok && check.preset_id === presetId;
    viewer.boxes = measured ? (check.landmarks || []).flatMap((l) => {
      const saved = preset.landmark_list.find((x) => x.id === l.id);
      const out = [{ x: l.x, y: l.y, w: l.w, h: l.h, color: l.found ? '#3ccf7a' : '#ff6b6b', label: l.found ? 'found' : 'not found' }];
      if (saved) out.push({ x: saved.x, y: saved.y, w: saved.w, h: saved.h, color: 'rgba(255,255,255,.8)', dashed: true });
      return out;
    }) : [];
    if (measured && Math.hypot(check.dx, check.dy) > 2) {
      viewer.arrow = [0.5, 0.5, 0.5 - check.dx / viewer.natural[0], 0.5 - check.dy / viewer.natural[1]];
    }
    viewer.draw();
    $('#cmp-legend', m.el).innerHTML = measured
      ? `Off by <strong>${check.dx} px</strong> horizontally and <strong>${check.dy} px</strong> vertically (${Math.hypot(check.dx, check.dy).toFixed(1)} px; tolerance ${check.tolerance_px} px) —
        matched “${esc(check.reference)}”, confidence ${Math.round(check.confidence * 100)}%. Dashed boxes: where the landmarks should be. The arrow shows the correction needed.
        Slide “Saved view” to fade the saved picture in and out.`
      : `This picture doesn’t match “${esc(preset.name)}”. ${esc(check.reason || '')} The faded image is the saved view, for comparison.`;
  }

  $('#cmp-preset', m.el).onchange = (e) => { presetId = e.target.value; $('#cmp-setup', m.el).href = `#/preset/${presetId}`; measure(); };
  $('#cmp-alpha', m.el).oninput = (e) => { alpha = Number(e.target.value); viewer.ghostAlpha = alpha; viewer.draw(); };
  $$('#cmp-mode button', m.el).forEach((b) => b.onclick = () => {
    $$('#cmp-mode button', m.el).forEach((x) => x.classList.toggle('on', x === b)); mode = b.dataset.m; viewer.ghostMode = mode; viewer.draw();
  });
  $('#cmp-refresh', m.el).onclick = () => act($('#cmp-refresh', m.el), measure);
  $('#cmp-setup', m.el).onclick = () => m.close();
  $('#cmp-align', m.el).onclick = () => act($('#cmp-align', m.el), async () => {
    await api('POST', `/api/presets/${presetId}/align`);
    toast('Moving to the preset and aligning…'); m.close(); if (onAlign) onAlign();
  });
  if (!presets.length) { $('#cmp-legend', m.el).textContent = 'No preset has a saved view yet.'; return; }
  if (check) await show(); else await measure();
}

/* ---------- add camera ---------- */
/* Per-driver hints for the add-camera form. Drivers not listed here get the generic text. */
const DRIVER_HINTS = {
  tplink_tapo: { user: 'Tapo app → Camera settings → Advanced → Camera Account', stream: 'stream1',
    streamHint: 'Use the main (high-resolution) stream.' },
  // No stream: the app cannot read these cameras' RTSP directly, so there is no default URL to fill in.
  gwell_yoosee_a28b: { user: 'The camera\'s admin account from the Yoosee app (ONVIF does not check it)',
    streamHint: 'ffmpeg cannot read these cameras over RTSP/TCP: prefer a go2rtc restream URL, or go2rtc\'s frame.jpeg as the snapshot URL.' },
  gwell_yoosee_e27: { user: 'The camera\'s admin account from the Yoosee app (ONVIF does not check it)',
    streamHint: 'Prefer a go2rtc restream of the camera (onvif2 is 640x360, onvif1 1280x720), or go2rtc\'s frame.jpeg as the snapshot URL.' },
  xiongmai_icsee_a28b: { user: 'The camera account from the iCSee app', stream: 'cam/realmonitor?channel=0&subtype=0',
    streamHint: 'Main stream. Both lenses come stacked in one frame; the app uses the bottom (PTZ) half.' },
};

async function renderAdd() {
  crumbs([['Cameras', '#/'], ['Add camera']]);
  const [cameras, drivers] = await Promise.all([api('GET', '/api/cameras'), api('GET', '/api/drivers')]);
  const real = drivers.filter((d) => !d.simulated);
  const used = new Set(cameras.map((c) => c.proxy_port));
  let port = 2000; while (used.has(port)) port++;
  app.innerHTML = `<div class="card" style="max-width:860px;margin:0 auto">
    <h1>Add a camera</h1>
    <p class="muted">The app needs to control the camera (ONVIF) and see its picture. Nothing is changed on the camera.</p>
    ${settings.simulation_enabled ? `<label class="inline" style="margin:.8rem 0"><input type="checkbox" id="sim"> Use a simulated camera (to try the app without hardware)</label>` : ''}
    <form id="add" class="stack" autocomplete="off">
      <label>Name<input name="name" placeholder="e.g. Front yard" required></label>
      <div id="real" class="stack">
        <div class="section-title">Camera control (ONVIF)</div>
        <label>Camera type<select name="adapter_type">${real.map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('')}</select></label>
        <div class="form-grid">
          <label>Camera IP address<input name="onvif_host" placeholder="192.168.1.20"></label>
          <label>ONVIF port<input name="onvif_port" type="number" value="2020"><span class="hint" id="port-hint"></span></label>
          <label>Username<input name="onvif_username" autocomplete="off"><span class="hint" id="user-hint"></span></label>
          <label>Password<input name="onvif_password" type="password" autocomplete="new-password"></label>
        </div>
        <div class="section-title">Camera picture</div>
        <label>RTSP stream URL<input name="stream_url" placeholder="rtsp://user:password@192.168.1.20:554/stream1">
          <span class="hint"><span id="stream-hint"></span> <a href="#" id="tapo-url">Fill in the default</a></span></label>
        <label>Snapshot URL (optional, faster)<input name="snapshot_url" placeholder="http://FRIGATE-HOST:1984/api/frame.jpeg?src=front_yard">
          <span class="hint">If Frigate's go2rtc already streams this camera, its frame URL gives pictures in a fraction of a second instead of opening the stream each time.</span></label>
      </div>
      <div class="section-title">Frigate connection</div>
      <label>Proxy port<input name="proxy_port" type="number" value="${port}" required>
        <span class="hint">Frigate will connect to this server on this port instead of the camera. Each camera needs its own port.</span></label>
      <div id="test-result"></div>
      <div class="row spread"><a href="#/">Cancel</a>
        <div class="row"><button type="button" id="test">Test connection</button><button class="primary" id="save">Save camera</button></div></div>
    </form></div>`;
  const form = $('#add');
  const sim = $('#sim');
  if (sim) sim.onchange = () => { $('#real').style.display = sim.checked ? 'none' : ''; };
  const driver = () => real.find((d) => d.id === form.adapter_type.value) || real[0];
  let defaultPort = driver().default_onvif_port;
  const showDriver = () => {
    const d = driver(), hints = DRIVER_HINTS[d.id] || {};
    if (Number(form.onvif_port.value) === defaultPort) form.onvif_port.value = d.default_onvif_port;  // keep a port the user typed
    defaultPort = d.default_onvif_port;
    $('#port-hint').textContent = `${d.vendor} cameras use ${d.default_onvif_port}`;
    $('#user-hint').textContent = hints.user || 'The camera\'s ONVIF account';
    $('#stream-hint').textContent = hints.streamHint || 'Use the main (high-resolution) stream.';
    $('#tapo-url').style.display = hints.stream ? '' : 'none';
  };
  form.adapter_type.onchange = showDriver;
  showDriver();
  const payload = () => {
    const data = Object.fromEntries(new FormData(form));
    data.onvif_port = Number(data.onvif_port || defaultPort); data.proxy_port = Number(data.proxy_port);
    if (sim && sim.checked) data.adapter_type = 'simulation';
    return data;
  };
  $('#tapo-url').onclick = (e) => {
    e.preventDefault();
    const d = payload();
    if (!d.onvif_host || !d.onvif_username || !d.onvif_password) { toast('Fill in IP address, username and password first', 'warning'); return; }
    const path = (DRIVER_HINTS[driver().id] || {}).stream || 'stream1';
    form.stream_url.value = `rtsp://${encodeURIComponent(d.onvif_username)}:${encodeURIComponent(d.onvif_password)}@${d.onvif_host}:554/${path}`;
  };
  $('#test').onclick = () => act($('#test'), async () => {
    $('#test').innerHTML = 'Testing…';
    const r = await api('POST', '/api/cameras/test', payload());
    const line = (ok, title, msg) => `<div class="check"><span class="dot ${ok ? 'green' : 'red'}" style="margin-top:.35rem"></span><div><strong>${title}</strong><div class="muted small">${esc(msg)}</div></div></div>`;
    $('#test-result').innerHTML = `<div class="callout">${line(r.onvif.ok, 'Camera control', r.onvif.message)}${line(r.image.ok, 'Picture', r.image.message)}</div>`;
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    act($('#save'), async () => {
      $('#save').innerHTML = 'Saving…';
      const r = await api('POST', '/api/cameras', payload());
      r.warnings.forEach((w) => toast(w, 'warning', 9000));
      toast('Camera added', 'success');
      location.hash = `#/camera/${r.camera.id}`;
    });
  };
}

/* ---------- camera page ---------- */
const SETUP_CHIP = {
  needs_reference: ['yellow', 'Needs a saved view'],
  needs_landmarks: ['yellow', 'Add landmarks'],
  ready: ['green', 'Ready'],
};
const RESULT_CHIP = {
  aligned: 'green', improved: 'green', no_reference: 'yellow', not_calibrated: 'yellow', too_far: 'yellow',
  reverted: 'red', lost: 'red', failed: 'red', not_configured: '',
};
const RESULT_LABEL = {
  aligned: 'Aligned', improved: 'Close', no_reference: 'No matching view', not_calibrated: 'Not calibrated', too_far: 'Too far off',
  reverted: 'Sent back to preset', lost: 'Lost track', failed: 'Failed', not_configured: 'Not set up', never_run: 'Never run',
};

/* Activity list: newest first, scrolls inside its own box, loads older events as you scroll down. */
function createActivityFeed(box, cameraId, pageSize = 30) {
  let events = [], done = false, loading = false, failed = false;
  box.innerHTML = '<div class="list"></div><div class="feed-foot"></div>';
  const list = $('.list', box), foot = $('.feed-foot', box);
  const url = (before) => `/api/events?camera_id=${cameraId}&limit=${pageSize}${before ? `&before=${encodeURIComponent(before)}` : ''}`;
  const color = (level) => ({ success: 'green', warning: 'yellow', error: 'red' })[level] || 'blue';

  function render(prepended = false) {
    const keepOffset = prepended && box.scrollTop > 0 ? box.scrollHeight - box.scrollTop : null;
    list.innerHTML = events.map((e) => `<div class="item"><span class="dot ${color(e.level)}"></span>
      <span>${esc(e.message)}</span><time title="${esc(new Date(e.created_at).toLocaleString())}">${ago(e.created_at)}</time></div>`).join('');
    if (keepOffset !== null) box.scrollTop = box.scrollHeight - keepOffset;  // new events on top don't push the reader's place
    foot.innerHTML = loading ? '<span class="spinner small"></span> Loading…'
      : failed ? 'Could not load the activity. <a href="#" data-retry>Try again</a>'
      : !events.length ? 'Nothing has happened yet.'
      : done && events.length > pageSize ? 'That’s everything.' : '';
    const retry = $('[data-retry]', foot);
    if (retry) retry.onclick = (e) => { e.preventDefault(); failed = false; events.length ? loadMore() : refresh(); };
  }

  const nearBottom = () => box.scrollHeight - box.scrollTop - box.clientHeight < 150;

  async function loadMore() {
    if (loading || done || failed || !events.length) return;
    loading = true; render();
    try {
      const older = await api('GET', url(events[events.length - 1].id));
      const seen = new Set(events.map((e) => e.id));
      events.push(...older.filter((e) => !seen.has(e.id)));
      done = older.length < pageSize;
    } catch { failed = true; }
    loading = false; render();
    if (nearBottom()) loadMore();  // the box isn't full yet
  }

  async function refresh() {
    if (loading) return;
    const first = !events.length;
    if (first) { loading = true; render(); }
    try {
      const latest = await api('GET', url());
      const seen = new Set(events.map((e) => e.id));
      if (first || !latest.some((e) => seen.has(e.id))) {
        events = latest; done = latest.length < pageSize;  // first load, or too much happened to stitch the lists together
      } else {
        events = [...latest.filter((e) => !seen.has(e.id)), ...events];
      }
      failed = false;
    } catch { if (first) failed = true; }
    loading = false; render(!first);
    if (nearBottom()) loadMore();
  }

  box.addEventListener('scroll', () => { if (nearBottom()) loadMore(); });
  refresh();
  return { refresh };
}

async function renderCamera(cameraId) {
  let camera = await api('GET', `/api/cameras/${cameraId}`);
  crumbs([['Cameras', '#/'], [camera.name]]);
  app.innerHTML = `<div class="row spread"><div class="row"><h1 id="cam-name"></h1><span id="cam-chips" class="row"></span></div>
      <div class="row"><button id="settings">Settings</button></div></div>
    <div id="job" style="margin-top:1rem"></div>
    <div class="two-col" style="margin-top:1rem">
      <div class="steps" id="steps"></div>
      <div class="side-sticky"><div class="card activity-card"><h2>Activity</h2><div id="activity" class="activity"></div></div></div>
    </div>`;

  const refresh = async () => { camera = await api('GET', `/api/cameras/${cameraId}`); draw(); };
  const activity = createActivityFeed($('#activity'), cameraId);
  const loadActivity = () => activity.refresh();

  function draw() {
    $('#cam-name').textContent = camera.name;
    $('#cam-chips').innerHTML = `${camera.adapter_type === 'simulation' ? '<span class="chip blue">Simulated</span>' : `<span class="chip">${esc(camera.onvif_host)}:${camera.onvif_port}</span>`}`;
    const cal = camera.calibration;
    const virtual = camera.presets_mode === 'virtual';  // the camera keeps no presets: they are saved in this app
    const connected = virtual ? Object.keys(camera.capabilities || {}).length > 0 : camera.presets_total > 0;
    const anyReady = camera.presets_ready > 0;
    const presetOptions = camera.presets.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    $('#steps').innerHTML = `
      ${camera.adapter_type === 'simulation' ? simulationCard() : ''}
      <div class="step ${connected ? 'done' : 'todo'}"><div class="num">${connected ? '✓' : '1'}</div><div class="body">
        <div class="row spread"><h2>Connection</h2><button class="small" data-act="discover">${virtual ? 'Check connection' : 'Reload presets'}</button></div>
        ${virtual ? (connected ? `<p class="muted">Connected · ${esc(camera.driver_label)}. This camera keeps no presets; they are saved in this app.</p>`
          : `<p>Not connected yet. Check the camera's address, then press <em>Check connection</em>.</p>`)
          : connected ? `<p class="muted">Connected · ${camera.presets_total} preset(s) on the camera.</p>`
          : `<p>No presets loaded yet. Make sure the presets exist in the camera's app, then press <em>Reload presets</em>.</p>`}
        ${camera.capabilities && camera.capabilities.relative_move === false ? '<div class="callout warn">The camera does not advertise RelativeMove, which corrections need.</div>' : ''}
      </div></div>

      <div class="step ${cal ? 'done' : 'todo'}"><div class="num">${cal ? '✓' : '2'}</div><div class="body">
        <h2>Calibration</h2>
        ${cal ? calibrationSummary(camera) : `<p>The camera makes about 30 small moves (1–4 minutes; quicker with a snapshot URL) so the app learns which way its motors
          really move the picture, how big a step is, how much slack the gears have and how consistent the motor is. Nothing is assumed,
          so upside-down and unusual mountings work too.</p>`}
        <div class="row" style="margin-top:.6rem">
          ${presetOptions ? `<label class="inline">At preset <select id="cal-preset">${presetOptions}</select></label>` : ''}
          <button class="${cal ? '' : 'primary'}" data-act="calibrate" ${connected ? '' : 'disabled'}>${cal ? 'Recalibrate' : 'Calibrate now'}</button>
        </div>
        <p class="hint">Pick a preset that looks at a detailed, still scene (not sky or a plain wall).</p>
      </div></div>

      <div class="step ${anyReady ? 'done' : 'todo'}"><div class="num">${anyReady ? '✓' : '3'}</div><div class="body">
        <h2>Presets</h2>
        <p class="muted">For each preset, save the exact view once. The app then corrects the camera onto it whenever the preset is called.</p>
        ${camera.presets.map(presetRow).join('') || '<p class="muted">No presets yet.</p>'}
        ${virtual ? `<div class="row" style="margin-top:.6rem"><button class="small primary" data-act="save-preset">${icon('plus')}Save current view as preset</button>
          <span class="hint">Point the camera with Frigate's PTZ controls first. Moves are open loop, so presets are reached roughly and then fine-aligned.</span></div>` : ''}
      </div></div>

      <div class="step ${camera.proxy_running ? '' : 'todo'}"><div class="num">4</div><div class="body">
        <h2>Connect Frigate</h2>
        ${camera.proxy_running ? `<p>In Frigate's config, point this camera's <code>onvif</code> section at <strong>this server</strong>, port <strong>${camera.proxy_port}</strong>.
          Everything Frigate sends is passed straight through to the camera (manual pan/tilt keeps working); when Frigate calls a preset, the fine alignment runs automatically.</p>`
          : `<div class="callout error">The Frigate port ${camera.proxy_port} is not open. Choose another port in Settings.</div>`}
        <pre id="yaml">…</pre>
        <div class="row"><button class="small" data-act="copy-yaml">Copy</button>
        <span class="hint">Use the camera's own ONVIF username and password — the proxy forwards them to the camera.</span></div>
        <p class="hint">Docker: publish port ${camera.proxy_port} (see docker-compose.yml). After changing Frigate's config, restart Frigate.</p>
      </div></div>`;
    api('GET', `/api/cameras/${cameraId}/frigate-config`).then((r) => { const el = $('#yaml'); if (el) el.textContent = r.yaml; }).catch(() => {});
  }

  function simulationCard() {
    return `<div class="card slim"><div class="row spread"><strong>Simulator</strong><span class="muted small">Change the lighting to try day/night references</span></div>
      <div class="row" style="margin-top:.5rem"><button class="small" data-act="sim" data-lighting="day">${icon('sun')}Daylight</button>
      <button class="small" data-act="sim" data-lighting="night_color">${icon('lamp')}Night with lamps</button>
      <button class="small" data-act="sim" data-lighting="night_ir">${icon('moon')}Night infrared</button></div></div>`;
  }

  function calibrationSummary(c) {
    const s = c.calibration;
    const tolerance = c.settings.tolerance_px;
    const notes = [s.overlay_cells ? 'On-screen clock detected and ignored.' : '',
      Array.isArray(s.min_command_px) && s.min_command_px[0] ? `The camera refuses moves under ~${s.min_command_px[0]} / ${s.min_command_px[1]} px, so smaller corrections are made in two steps.` : ''].filter(Boolean);
    return `<dl class="stats">
        <div><dt>Mounting</dt><dd>${esc(s.directions || s.mounting)}</dd></div>
        <div><dt>Precision</dt><dd>±${s.expected_precision_px} px</dd></div>
        <div><dt>Gear slack</dt><dd>${s.backlash_px[0]} / ${s.backlash_px[1]} px</dd></div>
        <div><dt>Smallest step</dt><dd>${s.min_step_px[0]} / ${s.min_step_px[1]} px</dd></div>
        <div><dt>Repeatability</dt><dd>${s.repeatability_px[0]} / ${s.repeatability_px[1]} px</dd></div>
        ${s.motion_latency_s != null ? `<div><dt>Motion latency</dt><dd>${s.motion_latency_s} s</dd></div>` : ''}
        <div><dt>Calibrated</dt><dd>${ago(s.calibrated_at)}</dd></div>
      </dl>
      <p class="hint">Pairs of values are pan / tilt. ${notes.join(' ')}</p>
      <p>Alignment stops when the view is within <strong>${tolerance} px</strong> of the saved spot.
      ${Math.round(tolerance) !== s.recommended_tolerance_px ? `<button class="small" data-act="apply-tol">Use recommended ${s.recommended_tolerance_px} px</button>` : ''}</p>`;
  }

  function presetRow(p) {
    const [color, label] = SETUP_CHIP[p.setup];
    const r = p.last_result || {};
    const result = p.last_status && p.last_status !== 'never_run'
      ? `<span class="small"><span class="dot ${RESULT_CHIP[p.last_status] || ''}"></span> ${esc(RESULT_LABEL[p.last_status] || p.last_status)}${r.message ? ` — ${esc(r.message)}` : ''} <span class="muted">${ago(p.last_run_at)}${r.source === 'frigate' ? ' · from Frigate' : ''}</span></span>` : '';
    return `<div class="preset-row">
      <div class="name">${esc(p.name)}</div>
      <div class="info"><div class="row"><span class="chip ${color}">${label}</span>
        ${p.lighting_labels.length ? `<span class="muted small">${p.lighting_labels.map(esc).join(' · ')}</span>` : ''}
        ${p.suggested_references ? `<span class="chip yellow">${p.suggested_references} suggested view(s) to review</span>` : ''}
        ${p.alignment_enabled ? '' : '<span class="chip">alignment off</span>'}</div>${result}</div>
      <div class="row"><button class="small" data-act="align" data-id="${p.id}" ${p.setup === 'needs_reference' ? 'disabled' : ''}>Go + align</button>
      ${p.kind === 'virtual' ? `<button class="small" data-act="rename-preset" data-id="${p.id}" data-name="${esc(p.name)}">Rename</button>
        <button class="small" data-act="delete-preset" data-id="${p.id}" data-name="${esc(p.name)}">Delete</button>` : ''}
      <a class="btn small ${p.setup === 'ready' ? '' : 'primary'}" href="#/preset/${p.id}">${p.setup === 'ready' ? 'Edit' : 'Set up'} →</a></div></div>`;
  }

  handlers = {
    discover: (b) => act(b, async () => { const r = await api('POST', `/api/cameras/${cameraId}/discover`); r.warnings.forEach((w) => toast(w, 'warning')); camera = r.camera; draw(); toast('Presets reloaded', 'success'); }),
    calibrate: (b) => act(b, async () => {
      const presetId = $('#cal-preset') ? $('#cal-preset').value : null;
      await api('POST', `/api/cameras/${cameraId}/calibrate`, { preset_id: presetId }); watcher.kick(); toast('Calibration started — the camera will move around for a few minutes');
    }),
    'apply-tol': (b) => act(b, async () => { camera = await api('POST', `/api/cameras/${cameraId}/apply-recommended-tolerance`); draw(); }),
    align: (b) => act(b, async () => { await api('POST', `/api/presets/${b.dataset.id}/align`); watcher.kick(); }),
    // Ask for the name before act(): askText never settles when the dialog is cancelled.
    'save-preset': async (b) => {
      const name = await askText('Name for this view', '');
      if (!name) return;
      act(b, async () => {
        const preset = await api('POST', `/api/cameras/${cameraId}/presets`, { name });
        toast(`Saved “${preset.name}”. Now save its exact view.`, 'success');
        location.hash = `#/preset/${preset.id}`;
      });
    },
    'rename-preset': async (b) => {
      const name = await askText('Rename preset', b.dataset.name);
      if (!name || name === b.dataset.name) return;
      act(b, async () => { await api('PATCH', `/api/presets/${b.dataset.id}`, { name }); await refresh(); });
    },
    'delete-preset': (b) => act(b, async () => {
      if (!await confirmBox('Delete preset?', `“${esc(b.dataset.name)}” and its saved views are removed. Frigate no longer sees it.`, 'Delete', true)) return;
      camera = await api('DELETE', `/api/presets/${b.dataset.id}`); draw(); toast('Preset deleted', 'success');
    }),
    'copy-yaml': () => { navigator.clipboard.writeText($('#yaml').textContent).then(() => toast('Copied', 'success')); },
    sim: (b) => act(b, async () => { await api('POST', `/api/cameras/${cameraId}/simulate`, { lighting: b.dataset.lighting }); toast(`Simulated lighting: ${b.textContent.trim()}`); }),
  };
  $('#settings').onclick = () => openCameraSettings(camera, async () => { await refresh(); });

  draw();
  const watcher = watchJob(cameraId, $('#job'), () => { refresh(); loadActivity(); });
  every(15000, loadActivity);
}

function openCameraSettings(camera, onSaved) {
  const s = camera.settings;
  const m = openModal(`<header><h2>Settings · ${esc(camera.name)}</h2><button class="ghost icon-btn" data-close aria-label="Close">${icon('x')}</button></header>
    <form id="cam-settings" class="stack">
      <div class="section-title">Alignment</div>
      <div class="form-grid">
        <label>Tolerance (px)<input name="tolerance_px" type="number" step="0.5" min="1" value="${s.tolerance_px}"><span class="hint">Stop correcting when this close to the saved spot.</span></label>
        <label>Safety limit (% of width)<input name="max_offset_pct" type="number" min="2" max="40" value="${Math.round(s.max_offset_fraction * 100)}"><span class="hint">Never correct further than this from the saved spot.</span></label>
      </div>
      <div class="section-title">Manual control from Frigate</div>
      <label class="inline"><input type="checkbox" name="nudge_enabled" ${s.nudge_enabled ? 'checked' : ''}> Make quick taps move a consistent amount</label>
      <div class="form-grid">
        <label>Tap step (px)<input name="nudge_px" type="number" min="5" max="400" value="${s.nudge_px}"><span class="hint">How far one quick tap moves the picture.</span></label>
        <label>Tap window (ms)<input name="tap_window_ms" type="number" min="80" max="1000" value="${s.tap_window_ms}"><span class="hint">Shorter presses count as a tap; holding moves normally (starts after this delay).</span></label>
      </div>
      <details><summary class="muted">Advanced</summary><div class="form-grid" style="margin-top:.6rem">
        <label>Max corrections<input name="max_iterations" type="number" min="1" max="20" value="${s.max_iterations}"></label>
        <label>Step gain<input name="step_gain" type="number" step="0.05" min="0.2" max="1" value="${s.step_gain}"><span class="hint">Fraction of the error corrected per step.</span></label>
        <label>Settle: minimum wait (s)<input name="settle_min_seconds" type="number" step="0.1" min="0" value="${s.settle_min_seconds}"></label>
        <label>Settle: give up after (s)<input name="settle_timeout_seconds" type="number" step="0.5" min="1" value="${s.settle_timeout_seconds}"></label>
      </div></details>
      <div class="section-title">Connection</div>
      <div class="form-grid">
        <label>Name<input name="name" value="${esc(camera.name)}"></label>
        <label>Frigate proxy port<input name="proxy_port" type="number" value="${camera.proxy_port}"></label>
        ${camera.adapter_type !== 'simulation' ? `
        <label>Camera IP<input name="onvif_host" value="${esc(camera.onvif_host)}"></label>
        <label>ONVIF port<input name="onvif_port" type="number" value="${camera.onvif_port}"></label>
        <label>Username<input name="onvif_username" value="${esc(camera.onvif_username)}"></label>
        <label>New password<input name="onvif_password" type="password" placeholder="leave empty to keep" autocomplete="new-password"></label>
        <label>New RTSP URL<input name="stream_url" placeholder="${esc(camera.stream_url || 'leave empty to keep')}"></label>
        <label>New snapshot URL<input name="snapshot_url" placeholder="${esc(camera.snapshot_url || 'none')}"></label>` : ''}
      </div>
      <label class="inline"><input type="checkbox" name="enabled" ${camera.enabled ? 'checked' : ''}> Enabled (Frigate proxy running)</label>
    </form>
    <footer style="justify-content:space-between"><button class="danger" id="delete">Delete camera</button>
      <div class="row"><button data-close>Cancel</button><button class="primary" id="save">Save</button></div></footer>`);
  $('#save', m.el).onclick = () => act($('#save', m.el), async () => {
    const f = $('#cam-settings', m.el);
    const d = Object.fromEntries(new FormData(f));
    const body = {
      tolerance_px: Number(d.tolerance_px), max_offset_fraction: Number(d.max_offset_pct) / 100, nudge_enabled: f.nudge_enabled.checked,
      nudge_px: Number(d.nudge_px), tap_window_ms: Number(d.tap_window_ms), max_iterations: Number(d.max_iterations),
      step_gain: Number(d.step_gain), settle_min_seconds: Number(d.settle_min_seconds), settle_timeout_seconds: Number(d.settle_timeout_seconds),
      name: d.name, proxy_port: Number(d.proxy_port), enabled: f.enabled.checked,
    };
    if (camera.adapter_type !== 'simulation') {
      Object.assign(body, { onvif_host: d.onvif_host, onvif_port: Number(d.onvif_port), onvif_username: d.onvif_username });
      for (const key of ['onvif_password', 'stream_url', 'snapshot_url']) if (d[key]) body[key] = d[key];
    }
    const r = await api('PATCH', `/api/cameras/${camera.id}`, body);
    r.warnings.forEach((w) => toast(w, 'warning', 9000));
    m.close(); toast('Settings saved', 'success'); onSaved();
  });
  $('#delete', m.el).onclick = async () => {
    if (!(await confirmBox('Delete camera?', `This removes <strong>${esc(camera.name)}</strong>, its calibration and all saved views. The camera itself is not changed.`, 'Delete', true))) return;
    await act(null, async () => { await api('DELETE', `/api/cameras/${camera.id}`); m.close(); location.hash = '#/'; toast('Camera deleted'); });
  };
}

/* ---------- preset page ---------- */
async function renderPreset(presetId) {
  let preset = await api('GET', `/api/presets/${presetId}`);
  let camera = await api('GET', `/api/cameras/${preset.camera.id}`);
  crumbs([['Cameras', '#/'], [camera.name, `#/camera/${camera.id}`], [preset.name]]);
  let view = 'saved';       // saved | live
  let tool = 'landmark';    // landmark | ignore
  let check = null;         // last check result
  let compare = 0;          // ghost opacity in live view
  let stepPx = 40;

  app.innerHTML = `<div class="row spread"><h1>${esc(preset.name)}</h1>
      <label class="inline"><input type="checkbox" id="enabled" ${preset.alignment_enabled ? 'checked' : ''}> Fine-align when Frigate selects this preset</label></div>
    <div class="two-col" style="margin-top:1rem">
      <div class="card sticky">
        <div class="toolbar">
          <div class="seg" id="view-seg"><button data-v="saved">Saved view</button><button data-v="live">Live</button></div>
          <div class="seg" id="tool-seg"><button data-t="landmark">${icon('target')}Add landmarks</button><button data-t="ignore">${icon('ban')}Ignore areas</button></div>
          <span id="live-tools" class="row"><button class="small" data-act="refresh-live">${icon('refresh')}Refresh</button>
            <label class="inline small">Compare with saved view <input type="range" id="compare" min="0" max="0.8" step="0.05" value="0"></label></span>
        </div>
        <div id="viewer"></div>
        <p id="legend" class="hint" style="margin-top:.6rem"></p>
      </div>
      <div><div id="job"></div><div id="side"></div></div>
    </div>`;

  const viewer = createViewer($('#viewer'));
  const master = () => preset.reference_list.find((r) => r.is_master);
  const camId = camera.id;

  async function showView() {
    $$('#view-seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === view));
    $$('#tool-seg button').forEach((b) => b.classList.toggle('on', b.dataset.t === tool));
    $('#tool-seg').style.display = view === 'saved' && master() ? '' : 'none';
    $('#live-tools').style.display = view === 'live' ? '' : 'none';
    viewer.onClick = null; viewer.onPaint = null; viewer.showGrid = false; viewer.arrow = null; viewer.ghostAlpha = 0;
    $('#viewer').classList.remove('clickable');
    if (view === 'saved') {
      const m = master();
      if (!m) {
        await viewer.load(`/api/cameras/${camId}/snapshot?w=1920&t=${Date.now()}`).catch((e) => toast(e.message, 'error'));
        viewer.boxes = []; viewer.ignore = []; viewer.overlay = []; viewer.draw();
        $('#legend').textContent = 'This is the camera right now. Point it at the exact spot you want, then press “Save this view”.';
        return;
      }
      if (!viewer.img || !viewer.img.src.includes(m.id)) await viewer.load(m.image_url);
      viewer.ignore = [...preset.ignore_cells]; viewer.overlay = [...preset.overlay_cells];
      viewer.boxes = preset.landmark_list.map((l, i) => ({ x: l.x, y: l.y, w: l.w, h: l.h, color: badgeColor(l.enabled ? l.badge : 'off'), label: `${i + 1}` }));
      $('#viewer').classList.add('clickable');
      if (tool === 'landmark') {
        viewer.onClick = (x, y) => addLandmark(x, y);
        $('#legend').innerHTML = 'Click a <strong>fixed</strong> object — a post, corner, sign or mailbox. The app picks the area around it and grades it. Avoid plants, sky, cars and shadows.';
      } else {
        viewer.showGrid = true;
        viewer.onPaint = (cells) => saveIgnore(cells);
        $('#legend').innerHTML = 'Click or drag over squares to ignore them (trees, sky, a busy street). <span style="color:#c4b5fd">Purple</span> squares are the on-screen clock, found automatically.';
      }
      viewer.draw();
    } else {
      await loadLive();
    }
  }

  async function loadLive(url) {
    await viewer.load(url || `/api/cameras/${camId}/snapshot?w=1920&t=${Date.now()}`).catch((e) => toast(e.message, 'error'));
    const m = master();
    viewer.boxes = []; viewer.ignore = []; viewer.overlay = []; viewer.arrow = null;
    if (m) { await viewer.setGhost(m.image_url); viewer.ghostOffset = [0, 0]; viewer.ghostAlpha = compare; viewer.ghostMode = 'source-over'; }
    if (check && url) {
      viewer.boxes = (check.landmarks || []).flatMap((l) => {
        const saved = preset.landmark_list.find((x) => x.id === l.id);
        const out = [{ x: l.x, y: l.y, w: l.w, h: l.h, color: l.found ? '#3ccf7a' : '#ff6b6b', label: l.found ? 'found' : 'not found' }];
        if (saved) out.push({ x: saved.x, y: saved.y, w: saved.w, h: saved.h, color: 'rgba(255,255,255,.8)', dashed: true });
        return out;
      });
      if (check.ok && Math.hypot(check.dx, check.dy) > 2) {
        const w = viewer.natural[0], h = viewer.natural[1];
        viewer.arrow = [0.5, 0.5, 0.5 - check.dx / w, 0.5 - check.dy / h];
      }
    }
    viewer.draw();
    $('#legend').innerHTML = check && url
      ? (check.ok ? `Off by <strong>${check.dx} px</strong> horizontally and <strong>${check.dy} px</strong> vertically (matched “${esc(check.reference)}”, confidence ${Math.round(check.confidence * 100)}%). Dashed boxes: where the landmarks should be. The arrow shows the correction needed.`
        : `Could not match this picture to a saved view. ${esc(check.reason || '')}`)
      : 'Live picture from the camera. Slide “Compare” to fade in the saved view and see how far off the camera is.';
  }

  function badgeColor(b) { return { green: '#3ccf7a', yellow: '#f2c14e', red: '#ff6b6b', off: '#6b7a90' }[b] || '#93a2b6'; }

  async function addLandmark(x, y) {
    await act(null, async () => {
      const r = await api('POST', `/api/presets/${presetId}/landmarks`, { x, y });
      preset = r.preset;
      const l = r.landmark;
      toast(`${{ green: 'Good landmark', yellow: 'Usable landmark', red: 'Not usable' }[l.badge]}: ${l.reason}`, { green: 'success', yellow: 'warning', red: 'error' }[l.badge], 7000);
      drawSide(); showView();
    });
  }

  let ignoreTimer = null;
  function saveIgnore(cells) {
    clearTimeout(ignoreTimer);
    ignoreTimer = setTimeout(() => act(null, async () => { preset = await api('PATCH', `/api/presets/${presetId}`, { ignore_cells: cells }); drawSide(); }), 300);
  }

  function drawSide() {
    const refs = preset.reference_list;
    const active = refs.filter((r) => r.status === 'active');
    const suggested = refs.filter((r) => r.status === 'suggested');
    const r = preset.last_result || {};
    $('#side').innerHTML = `
      <div class="card"><h2>1 · Point the camera</h2>
        <div class="row" style="align-items:flex-start;gap:1rem">
          <div class="dpad"><button class="up" data-act="nudge" data-dir="up" title="Move view up" aria-label="Move view up">${icon('up')}</button><button class="left" data-act="nudge" data-dir="left" title="Move view left" aria-label="Move view left">${icon('left')}</button>
            <span class="mid">${stepPx}px</span><button class="right" data-act="nudge" data-dir="right" title="Move view right" aria-label="Move view right">${icon('right')}</button><button class="down" data-act="nudge" data-dir="down" title="Move view down" aria-label="Move view down">${icon('down')}</button></div>
          <div class="stack" style="gap:.5rem">
            <button data-act="goto">Go to preset</button>
            <div class="seg" id="step-seg">${[10, 40, 120].map((p) => `<button data-act="step" data-px="${p}" class="${p === stepPx ? 'on' : ''}">${p === 10 ? 'Fine' : p === 40 ? 'Medium' : 'Large'}</button>`).join('')}</div>
            ${preset.camera.calibrated ? '' : '<span class="hint">Calibrate the camera for exact arrow directions.</span>'}
          </div></div></div>

      <div class="card"><h2>2 · Saved views</h2>
        ${active.length ? `<p class="muted small">One per lighting condition. The app automatically uses whichever matches best.</p>` : `<p>Point the camera at the <strong>exact</strong> spot you want this preset to show, then save it.</p>`}
        ${suggested.map((ref) => refRow(ref, true)).join('')}
        ${active.map((ref) => refRow(ref, false)).join('')}
        <button class="${active.length ? '' : 'primary big'}" style="margin-top:.6rem" data-act="capture">${active.length ? `${icon('plus')}Add view for the current lighting` : `${icon('camera')}Save this view as the exact spot`}</button>
      </div>

      <div class="card"><h2>3 · Landmarks</h2>
        ${master() ? `<p class="muted small">Fixed objects the app looks for. Click them in the saved view. 2–4 good ones spread over the picture work best.</p>
          ${preset.landmark_list.map(lmRow).join('') || '<p class="muted">No landmarks yet.</p>'}
          <button class="small" data-act="suggest" style="margin-top:.5rem">${icon('wand')}Suggest landmarks</button>` : '<p class="muted">Save a view first.</p>'}
      </div>

      <div class="card"><h2>4 · Test</h2>
        <div class="row"><button class="primary" data-act="align" ${active.length ? '' : 'disabled'}>Go + align</button>
          <button data-act="check" ${active.length ? '' : 'disabled'}>Check without moving</button></div>
        ${preset.last_status && preset.last_status !== 'never_run' ? `<p class="small" style="margin-top:.6rem"><span class="dot ${RESULT_CHIP[preset.last_status] || ''}"></span>
          <strong>${esc(RESULT_LABEL[preset.last_status] || preset.last_status)}</strong> — ${esc(r.message || '')} <span class="muted">${ago(preset.last_run_at)}</span></p>` : ''}
      </div>`;
  }

  function refRow(ref, isSuggested) {
    const light = ref.lighting || {};
    return `<div class="ref ${isSuggested ? 'suggested' : ''}"><img src="${ref.image_url}" alt="">
      <div><div class="row"><strong>${esc(ref.label)}</strong>${ref.is_master ? '<span class="chip blue">main</span>' : ''}
        ${isSuggested ? '<span class="chip yellow">suggested</span>' : ''}</div>
        <div class="muted small">${light.infrared ? 'infrared · ' : ''}brightness ${Math.round(light.brightness || 0)}${ref.use_count ? ` · used ${ref.use_count}×` : ''}</div>
        <div class="row" style="margin-top:.3rem">
          ${isSuggested ? `<button class="small primary" data-act="approve" data-id="${ref.id}">Approve</button><button class="small" data-act="del-ref" data-id="${ref.id}">Discard</button>`
            : `<button class="small ghost" data-act="rename-ref" data-id="${ref.id}">Rename</button><button class="small ghost danger" data-act="del-ref" data-id="${ref.id}">Delete</button>`}
        </div></div></div>`;
  }

  function lmRow(l, i) {
    const per = Object.values(l.per_reference || {});
    return `<div class="lm"><span class="dot ${l.enabled ? l.badge : ''}" style="margin-top:.35rem"></span>
      <div class="text"><strong>${i + 1}. ${esc(l.label)}</strong>${l.source === 'suggested' ? ' <span class="chip">suggested</span>' : ''}
        <div class="reason">${esc(l.reason)}</div>
        ${per.length ? `<div class="reason">${per.map((p) => `${p.ok ? '✔' : '✖'} ${esc(p.label)}`).join(' · ')}</div>` : ''}</div>
      <button class="small ghost icon-btn" data-act="del-lm" data-id="${l.id}" title="Remove" aria-label="Remove landmark">${icon('x')}</button></div>`;
  }

  async function reload() { preset = await api('GET', `/api/presets/${presetId}`); drawSide(); await showView(); }

  async function captureFlow(button) {
    await act(button, async () => {
      button.innerHTML = 'Taking pictures…';
      const cap = await api('POST', `/api/presets/${presetId}/capture`);
      if (cap.first) {
        const m = openModal(`<header><h2>Save this as the exact spot?</h2><button class="ghost icon-btn" data-close aria-label="Close">${icon('x')}</button></header>
          <div class="viewer"><img src="${cap.capture_url}" style="width:100%"></div>
          <p class="muted">Every time this preset is called, the app will move the camera until the picture matches this one.
            It will then suggest a few landmarks — you can change them.</p>
          <footer><button data-close>Not yet</button><button class="primary" id="save-first">Save as exact spot</button></footer>`);
        $('#save-first', m.el).onclick = () => act($('#save-first', m.el), async () => {
          preset = await api('POST', `/api/presets/${presetId}/references`, { capture_id: cap.capture_id, label: cap.lighting.label });
          m.close(); toast('Saved. Landmarks were suggested automatically — check them in the list.', 'success', 7000);
          view = 'saved'; drawSide(); await showView();
        });
      } else {
        lineUp(cap);
      }
    });
  }

  function lineUp(cap) {
    const est = cap.estimate;
    let offset = [est.dx, est.dy];
    const m = openModal(`<header><h2>Line up the new view</h2><button class="ghost icon-btn" data-close aria-label="Close">${icon('x')}</button></header>
      ${est.ok ? `<div class="callout ok">Lined up automatically (${esc(est.method)}, confidence ${Math.round(est.confidence * 100)}%). Check that the faded saved view sits exactly on top; drag it to fine-tune.</div>`
        : `<div class="callout warn">Couldn't line it up automatically — the lighting is too different. Drag the faded saved view until it sits exactly on top of the new picture.</div>`}
      <div class="toolbar"><div class="seg" id="mode"><button data-m="source-over" class="on">Fade</button><button data-m="difference">Difference</button></div>
        <label class="inline small">Opacity <input type="range" id="alpha" min="0.1" max="0.9" step="0.05" value="0.5"></label>
        <span class="muted small" id="off"></span></div>
      <div id="lineup"></div>
      <p class="hint">Drag the picture, or use the arrow keys (hold Shift for bigger steps). In “Difference” mode, a well lined-up picture turns dark.</p>
      <div class="form-grid"><label>Name for this lighting<input id="ref-label" value="${esc(cap.lighting.label)}"></label></div>
      <footer><button data-close>Cancel</button><button class="primary" id="save-ref">Save view</button></footer>`);
    const lv = createViewer($('#lineup', m.el));
    $('#lineup', m.el).classList.add('draggable');
    const showOff = () => { $('#off', m.el).textContent = `offset ${offset[0].toFixed(1)}, ${offset[1].toFixed(1)} px`; };
    lv.load(cap.capture_url).then(async () => {
      await lv.setGhost(master().image_url); lv.ghostAlpha = 0.5; lv.ghostOffset = [...offset]; lv.draw(); showOff();
    });
    lv.onDrag = (o) => { offset = o; showOff(); };
    $$('#mode button', m.el).forEach((b) => b.onclick = () => { $$('#mode button', m.el).forEach((x) => x.classList.toggle('on', x === b)); lv.ghostMode = b.dataset.m; lv.draw(); });
    $('#alpha', m.el).oninput = (e) => { lv.ghostAlpha = Number(e.target.value); lv.draw(); };
    const onKey = (e) => {
      const step = e.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d || e.target.tagName === 'INPUT') return;
      e.preventDefault(); offset = [offset[0] + d[0], offset[1] + d[1]]; lv.ghostOffset = [...offset]; lv.draw(); showOff();
    };
    document.addEventListener('keydown', onKey);
    const observer = new MutationObserver(() => { if (!m.el.isConnected) { document.removeEventListener('keydown', onKey); observer.disconnect(); } });
    observer.observe($('#modal-root'), { childList: true });
    $('#save-ref', m.el).onclick = () => act($('#save-ref', m.el), async () => {
      preset = await api('POST', `/api/presets/${presetId}/references`, {
        capture_id: cap.capture_id, offset_x: offset[0], offset_y: offset[1], label: $('#ref-label', m.el).value.trim() || null,
      });
      m.close(); toast('View saved for this lighting', 'success'); drawSide(); await showView();
    });
  }

  handlers = {
    nudge: (b) => act(b, async () => {
      const r = await api('POST', `/api/cameras/${camId}/nudge`, { direction: b.dataset.dir, px: stepPx });
      if (!r.calibrated) toast('Moved (direction may be reversed until the camera is calibrated)', 'warning');
      view = 'live'; check = null; setTimeout(() => showView(), 600);
    }),
    step: (b) => { stepPx = Number(b.dataset.px); drawSide(); },
    goto: (b) => act(b, async () => { await api('POST', `/api/presets/${presetId}/goto`); toast('Moving to the preset…'); view = 'live'; check = null; setTimeout(() => showView(), 2500); }),
    capture: (b) => captureFlow(b),
    approve: (b) => act(b, async () => { preset = await api('PATCH', `/api/references/${b.dataset.id}`, { status: 'active' }); drawSide(); toast('Approved', 'success'); }),
    'del-ref': async (b) => {
      const ref = preset.reference_list.find((x) => x.id === b.dataset.id);
      const extra = ref && ref.is_master ? ' This is the main view; the next view becomes the main one (or the landmarks are removed if it is the last).' : '';
      if (ref.status === 'active' && !(await confirmBox('Delete this view?', `Delete “${esc(ref.label)}”?${extra}`, 'Delete', true))) return;
      act(b, async () => { preset = await api("DELETE", `/api/references/${b.dataset.id}`); drawSide(); await showView(); });
    },
    'rename-ref': async (b) => {
      const ref = preset.reference_list.find((x) => x.id === b.dataset.id);
      const name = await askText('Rename view', ref.label); if (!name) return;
      act(null, async () => { preset = await api('PATCH', `/api/references/${ref.id}`, { label: name }); drawSide(); });
    },
    'del-lm': (b) => act(b, async () => { preset = await api('DELETE', `/api/landmarks/${b.dataset.id}`); drawSide(); await showView(); }),
    suggest: (b) => act(b, async () => { const r = await api('POST', `/api/presets/${presetId}/landmarks/suggest`); preset = r.preset; toast(r.added ? `Added ${r.added} landmark(s)` : 'No more good spots found — try clicking objects yourself', r.added ? 'success' : 'warning'); drawSide(); view = 'saved'; await showView(); }),
    align: (b) => act(b, async () => { await api('POST', `/api/presets/${presetId}/align`); watcher.kick(); toast('Moving to the preset and aligning…'); }),
    check: (b) => act(b, async () => { b.innerHTML = 'Checking…'; check = await api('POST', `/api/presets/${presetId}/check`); view = 'live'; showSegs(); await loadLive(check.capture_url); }),
    'refresh-live': (b) => act(b, async () => { check = null; await loadLive(); }),
  };
  const showSegs = () => { $$('#view-seg button').forEach((x) => x.classList.toggle('on', x.dataset.v === view)); $('#tool-seg').style.display = 'none'; $('#live-tools').style.display = ''; };
  $$('#view-seg button').forEach((b) => b.onclick = () => { view = b.dataset.v; check = null; showView(); });
  $$('#tool-seg button').forEach((b) => b.onclick = () => { tool = b.dataset.t; showView(); });
  $('#compare').oninput = (e) => { compare = Number(e.target.value); viewer.ghostAlpha = compare; viewer.draw(); };
  $('#enabled').onchange = (e) => act(null, async () => { preset = await api('PATCH', `/api/presets/${presetId}`, { alignment_enabled: e.target.checked }); toast(e.target.checked ? 'Fine alignment on' : 'Fine alignment off — Frigate presets pass straight through'); });

  drawSide();
  await showView();
  const watcher = watchJob(camId, $('#job'), (job) => { if (job) { reload(); if (job.kind === 'align') { view = 'live'; check = null; } } });
}

/* ---------- start ---------- */
api('GET', '/api/settings').then((s) => { settings = s; }).catch(() => {}).finally(route);
