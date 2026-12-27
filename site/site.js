/**
 * StarVessel landing page. No dependencies, not minified: read it top to bottom.
 *
 * One idea drives everything on #line. The page has a single ruled line, always an arc described by
 * its top point, its curvature and its length. Curvature 1/R makes it a circle (the Porthole),
 * zero makes it a ruler. Scrolling only interpolates those numbers, so the line never breaks.
 */
const root = document.documentElement;
const live = root.classList.contains('live');
const lang = document.body.dataset.lang;
const base = document.body.dataset.root;
const $ = (selector, within = document) => within.querySelector(selector);
const $$ = (selector, within = document) => [...within.querySelectorAll(selector)];
const text = JSON.parse($('#strings').textContent);

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const seg = (v, a, b) => clamp((v - a) / (b - a));
const ease = (t) => t * t * (3 - 2 * t);
const easeOut = (t) => 1 - (1 - t) ** 4;
const k = (n) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);

const NAV = 56;
const BLACK = '#0B0C0E';
const PAPER = '#F7F6F3';
const INK = '#111110';
const MUTED = '#6B6B65';
const SIGNAL = '#EA4B1E';
const MONO = "'Geist Mono', 'PingFang SC', 'Microsoft YaHei UI'";
const SANS = "'Geist', 'PingFang SC', 'Microsoft YaHei UI', sans-serif";
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const canvas = $('#line');
const ctx = canvas.getContext('2d');
const scenes = ['hero', 'turn', 'app', 'rules', 'kernel', 'limits', 'download'];
const section = Object.fromEntries(scenes.map((id) => [id, document.getElementById(id)]));

/* ---- Measurements ------------------------------------------------------------------------- */

let W = 0, H = 0, margin = 0, unit = 0, rulerY = 0, pageH = 0, portrait = false;
let top = {}, height = {}, heroRing, endRing, headline = 0, tickScale = 1.5;

function measure() {
  W = root.clientWidth;
  // On phones the toolbar slides in and out. Ignore that, or the line would jump.
  if (!H || Math.abs(innerHeight - H) > 130 || !matchMedia('(pointer: coarse)').matches) H = innerHeight;
  portrait = W < H * 0.9;
  margin = parseFloat(getComputedStyle($('.hero__text')).paddingLeft);
  unit = (W - 2 * margin) / 29;
  root.style.setProperty('--unit', `${unit}px`);
  if (live) {
    const ask = $('.turn__ask');
    rulerY = $('h2', ask).offsetHeight + 2 * parseFloat(getComputedStyle(ask).paddingBottom) + NAV;
    root.style.setProperty('--ry', `${rulerY}px`);
    const dpr = Math.min(devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  // The line has to reach the top bar as a flat rule before it starts to close again.
  if (live) section.limits.style.minHeight = `${$('#list').getBoundingClientRect().top - section.limits.getBoundingClientRect().top + H - NAV}px`;
  for (const id of scenes) {
    const box = section[id].getBoundingClientRect();
    top[id] = box.top + scrollY;
    height[id] = box.height;
  }
  pageH = root.scrollHeight;
  headline = $('.hero h1').getBoundingClientRect().top + scrollY;
  // On a phone the circle is far wider than the screen: its left edge still cuts the headline, never the buttons.
  tickScale = portrait ? 1.1 : 1.5;
  heroRing = portrait ? { r: H * 0.7, x: H * 0.7 + W * (lang === 'zh' ? 0.12 : 0.07), y: NAV + 24 } : { r: H * 0.68, x: W * 0.64, y: NAV + 28 };
  const dot = $('#slot').getBoundingClientRect().top + scrollY - top.download;
  endRing = portrait ? { r: H * 0.62, x: H * 0.62 - 8, y: Math.min(NAV + 44, dot - 0.28 * H) } : { r: H * 0.7, x: H * 0.7 + W * 0.092, y: NAV + 28 };
  drawReturns();
  layoutKernel();
  invalidate();
}

/* ---- The line ----------------------------------------------------------------------------- */

/** x, y: the arc's top point. c: curvature. len: half length. d: pixels per tick. v: tick value at the top point. */
const mix = (a, b, t) => {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const out = {};
  for (const key in a) out[key] = lerp(a[key], b[key], t);
  return out;
};

function at(line, s) {
  if (Math.abs(line.c) < 1e-7) return [line.x + s, line.y, 0];
  const angle = s * line.c;
  return [line.x + Math.sin(angle) / line.c, line.y + (2 * Math.sin(angle / 2) ** 2) / line.c, angle];
}

function drawLine(line) {
  const { len, d, v, tick, label, flip, wrap } = line;
  ctx.strokeStyle = ctx.fillStyle = INK;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const steps = clamp(Math.ceil((len * 2) / 5), 1, 700);
  for (let i = 0; i <= steps; i++) ctx.lineTo(...at(line, lerp(-len, len, i / steps)).slice(0, 2));
  ctx.stroke();
  if (tick < 0.02) return;

  ctx.font = `400 ${lerp(12, 13, clamp(tick - 1) * 2)}px ${MONO}`;
  ctx.beginPath();
  const first = Math.ceil(v - len / d + 1e-6);
  const last = Math.floor(v + len / d);
  for (let value = first; value <= last; value++) {
    if ((value < 0 || value > 128) && wrap < 0.99) continue;
    const [x, y, angle] = at(line, (value - v) * d);
    if (x < -30 || x > W + 30 || y < -30 || y > H + 60) continue;
    const major = value % 10 === 0;
    const size = tick * (8 + label * (major ? 14 : value % 5 === 0 ? 6 : 0)) * flip;
    const nx = -Math.sin(angle), ny = Math.cos(angle);
    ctx.moveTo(x, y);
    ctx.lineTo(x + nx * size, y + ny * size);
    if (major && label > 0.02) {
      const shown = ((value % 128) + 128) % 128;
      ctx.save();
      ctx.globalAlpha *= label;
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.fillText(shown === 0 ? '0' : `${shown}k`, 6, size + (flip < 0 ? 8 : 0));
      ctx.restore();
    }
  }
  ctx.stroke();
}

/** Everything under the arc is inside the Porthole. Follows the edge exactly, however large the circle. */
function traceWindow({ x, y, c }) {
  ctx.beginPath();
  const r = c ? 1 / c : Infinity;
  if (r < Math.max(W, H) * 1.4) return ctx.arc(x, y + r, r, 0, Math.PI * 2);
  for (let i = 0; i <= 60; i++) {
    const px = lerp(-4, W + 4, i / 60);
    const dx = px - x;
    ctx.lineTo(px, y + (dx * dx * c) / (1 + Math.sqrt(Math.max(0, 1 - (dx * c) ** 2))));
  }
  ctx.lineTo(W + 4, H + 400);
  ctx.lineTo(-4, H + 400);
  ctx.closePath();
}

/* ---- The Porthole follows the pointer ------------------------------------------------------ */

const hole = { x: 0, y: 0, toX: null, toY: 0, opened: 0 };
let openedAt = 0;

function moveHole(dt) {
  const restX = heroRing.x;
  const targetX = (hole.toX ?? restX) - restX;
  const pull = 1 - Math.exp(-dt / 150);
  hole.x += (targetX - hole.x) * pull;
  hole.y += (hole.toY - hole.y) * pull;
  return Math.abs(targetX - hole.x) + Math.abs(hole.toY - hole.y) > 0.3;
}

function bindHole() {
  const hero = section.hero;
  const range = $('#heroRange');
  const within = (x) => clamp(x, W * 0.08, Math.max(W * 0.94, heroRing.x + W * 0.5));
  let drag = null;
  hero.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'mouse') {
      hole.toX = within(event.clientX);
      hole.toY = clamp((event.clientY - H / 2) * 0.12, -20, 60);
    } else if (drag !== null) {
      hole.toX = within((hole.toX ?? heroRing.x) + event.clientX - drag);
      drag = event.clientX;
    }
    invalidate();
  });
  hero.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    hole.toX = null;
    hole.toY = 0;
    invalidate();
  });
  hero.addEventListener('pointerdown', (event) => { if (event.pointerType !== 'mouse') drag = event.clientX; });
  for (const end of ['pointerup', 'pointercancel']) addEventListener(end, () => { drag = null; });
  range.addEventListener('input', () => { hole.toX = within((range.value / 64) * heroRing.x); invalidate(); });
}

/** What the black box hides: the same turn the reader will run further down. */
function drawInside(y, alpha) {
  const room = headline - (heroRing.y + 64);
  if (alpha <= 0 || room < 90) return;
  const compact = portrait || room < 190;
  const bar = compact ? 14 : 24;
  const gap = compact ? 11 : 17;
  const size = compact ? 12.5 : 16;
  const block = bar * 2 + gap * 5 + size * 4;
  let cursor = heroRing.y + 62 + Math.max(0, (room - block) * (portrait ? 0.9 : 0.62)) - y;
  const scale = portrait ? unit * 0.94 : unit;
  const x0 = margin;
  // Labels line up, and stay clear of the rim, which sits further right the higher they are.
  const rimAt = (cy) => heroRing.x - Math.sqrt(Math.max(0, heroRing.r ** 2 - (heroRing.r + heroRing.y - cy - y) ** 2));
  const rim = rimAt(cursor + size * 0.4);
  const textX = portrait ? Math.min(rim + 22, W - margin - 220) : Math.max(x0 + scale * 12.6, rim + 46);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textBaseline = 'alphabetic';
  const request = (n, total, cached, before, colour) => {
    ctx.fillStyle = ctx.strokeStyle = colour;
    cursor += size;
    ctx.font = `600 ${size}px ${SANS}`;
    const name = `${text.request} ${n}  ${k(total * 1000)}`;
    ctx.fillText(name, Math.max(textX, rimAt(cursor - size) + 14), cursor);
    cursor += gap * 0.55;
    hatch(x0, cursor, scale * cached, bar, colour);
    ctx.fillRect(x0 + scale * cached, cursor, scale * (total - cached), bar);
    ctx.fillStyle = PAPER;
    ctx.fillRect(x0 + scale * before - 1, cursor, 2, bar);
    cursor += bar;
    return { end: x0 + scale * total, middle: cursor - bar / 2 };
  };
  request(1, 22.6, 16.384, 20.9, MUTED);
  cursor += gap + size;
  ctx.fillStyle = MUTED;
  ctx.font = `400 ${size}px ${SANS}`;
  let tx = textX;
  if (!compact) {
    ctx.fillText(text.vessel, tx, cursor);
    tx += ctx.measureText(text.vessel).width + size;
  }
  ctx.fillStyle = ctx.strokeStyle = INK;
  ctx.fillText(`${text.read} `, tx, cursor);
  tx += ctx.measureText(`${text.read} `).width;
  ctx.font = `400 ${size * 0.95}px ${MONO}`;
  const file = 'tests/auth_test.rs';
  ctx.fillText(file, tx, cursor);
  tx += ctx.measureText(file).width + size;
  const markY = Math.round(cursor - size * 0.36);
  ctx.fillRect(tx, markY - 4, 8, 8);
  cursor += gap * 1.5;
  const second = request(2, 24.6, 19.188, 22.6, INK);
  ctx.fillStyle = INK;
  ctx.lineWidth = 1;
  ctx.beginPath();
  // The return line turns before the rim's own ticks and labels.
  const inner = 2 * heroRing.x - rimAt(second.middle) - 64;
  const turn = Math.max(tx + 24, second.end + 26, Math.min(W - margin, x0 + scale * 26.8, inner));
  ctx.moveTo(tx + 8, markY + 0.5);
  ctx.lineTo(turn, markY + 0.5);
  ctx.lineTo(turn, second.middle);
  ctx.lineTo(second.end + 14, second.middle);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(second.end + 6, second.middle);
  ctx.lineTo(second.end + 16, second.middle - 5);
  ctx.lineTo(second.end + 16, second.middle + 5);
  ctx.fill();
  ctx.restore();
}

function hatch(x, y, w, h, colour) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = colour;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let i = x - h; i < x + w; i += 6.2) { ctx.moveTo(i, y + h); ctx.lineTo(i + h, y); }
  ctx.stroke();
  ctx.restore();
}

/* ---- Where the ruler and the two bars sit inside the real screenshot (image pixels) --------- */

const shot = $('#shot');
const inShot = lang === 'zh' ? { ruler: 302, bars: [376, 600] } : { ruler: 347, bars: [420, 644] };

function shotFrame() {
  const box = shot.getBoundingClientRect();
  const drawer = box.height > box.width;       // Narrow screens show the drawer only.
  const scale = box.width / (drawer ? 758 : 2240);
  return { scale, x: box.left + (1522 - (drawer ? 1482 : 0)) * scale, y: box.top, right: box.right };
}

/* ---- One turn ------------------------------------------------------------------------------ */

const demo = {
  1: { cached: 16384, buckets: [800, 700, 3500, 17600], before: [800, 700, 3500, 15900] },
  2: { cached: 19188, buckets: [800, 700, 5400, 17700], before: [800, 700, 3500, 17600] },
  run: { cached: 23552, buckets: [800, 700, 5620, 17810], before: [800, 700, 5400, 17700] },
  skip: { cached: 23552, buckets: [800, 700, 5420, 17810], before: [800, 700, 5400, 17700] },
};
const total = (request) => request.buckets.reduce((sum, n) => sum + n);
const plus = (n) => (n ? `+${k(n)}` : '');

const row = (id) => document.getElementById(id);
const [req1, req2, req3, outcome, confirmBox, reply] = ['req1', 'req2', 'req3', 'outcome', 'confirm', 'reply'].map(row);
let decision = null, decidedAt = 0, shown = 2, picked = false, reached = false;

function select(n, byHand = false) {
  if (byHand) picked = true;
  if (n === shown && !byHand) return;
  shown = n;
  const request = demo[n === 3 ? decision.kind : n];
  for (const button of $$('[data-req]')) button.setAttribute('aria-pressed', String(Number(button.dataset.req) === n));
  $('#ctxName').textContent = `${text.request} ${n}`;
  $('#ctxIn').textContent = k(total(request));
  $('#ctxReused').textContent = k(request.cached);
  $('#ctxFresh').textContent = k(total(request) - request.cached);
  request.buckets.forEach((size, i) => {
    $(`[data-bucket="${i}"]`).textContent = k(size);
    $(`[data-delta="${i}"]`).textContent = plus(size - request.before[i]);
  });
}

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

function decide(kind, command = 'cargo test --lib auth') {
  decision = { kind: kind === 'skip' ? 'skip' : 'run', edited: kind === 'edit', command, stage: 0 };
  decidedAt = performance.now();
  picked = false;
  const mark = el('i', { className: 'mark mark--run', id: 'mark2' });
  const [who, body] = outcome.children;
  if (kind === 'skip') {
    who.textContent = text.you;
    mark.className = 'mark';
    body.replaceChildren(`${text.skipped} `, el('code', { textContent: 'cargo test --lib auth' }), mark, el('small', { textContent: text.skipReason }));
  } else {
    who.textContent = text.vessel;
    body.replaceChildren(`${text.running} `, el('code', { textContent: command }), el('span', { className: 'ms', id: 'ms2' }), mark, el('small', { id: 'result', textContent: '\u00A0' }));
    if (kind === 'edit' && command !== 'cargo test --lib auth') {
      body.append(el('small', {}, `${text.proposed} `, el('code', { textContent: 'cargo test --lib auth' })));
    }
  }
  const data = demo[decision.kind];
  req3.style.setProperty('--in', total(data) / 1000);
  req3.style.setProperty('--cached', data.cached / 1000);
  req3.style.setProperty('--prev', 24.6);
  $('.req__name b', req3).textContent = k(total(data));
  $('.delta', req3).textContent = plus(total(data) - 24600);
  reply.textContent = '';
  confirmBox.hidden = true;
  outcome.hidden = req3.hidden = false;
  outcome.focus({ preventScroll: true });
  if (!live) finish();
  drawReturns();
  invalidate();
}

/** Plays the consequence of the reader's choice. Times are milliseconds after the click. */
function playDecision(now) {
  if (!decision) return false;
  const t = now - decidedAt - (decision.kind === 'skip' ? 0 : 910);
  if (t >= 0 && decision.stage < 1) { decision.stage = 1; settle(); }
  if (t >= 1050 && decision.stage < 2) { decision.stage = 2; finish(); }
  setReturn(2, seg(t, 120, 700));
  reveal(req3, t > 450);
  grow(req3, ease(seg(t, 560, 1050)));
  return t < 1200;
}

function settle() {
  if (decision.kind === 'skip') return;
  $('#mark2').className = 'mark';
  $('#ms2').textContent = '910ms';
  $('#result').textContent = decision.edited ? text.editedExit : text.exit;
  drawReturns(); // The duration just pushed the mark along.
}

function finish() {
  settle();
  decision.stage = 2;
  reply.textContent = decision.kind === 'skip' ? text.replySkip : text.replyRun;
  if (!picked) select(3);
}

function reset() {
  decision = null;
  picked = false;
  outcome.hidden = req3.hidden = true;
  confirmBox.hidden = false;
  toggleEdit(false);
  select(2);
  setReturn(2, 0);
  drawReturns();
  invalidate();
  $('[data-act="run"]').focus({ preventScroll: true });
}

function toggleEdit(on) {
  $('#ask').hidden = on;
  $('#editForm').hidden = !on;
  if (on) $('#editInput').focus({ preventScroll: true });
  drawReturns();
}

function bindTurn() {
  select(1, true);
  select(2, true);
  picked = false;
  for (const button of $$('[data-req]')) button.addEventListener('click', () => select(Number(button.dataset.req), true));
  confirmBox.addEventListener('click', (event) => {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act === 'edit') toggleEdit(true);
    else if (act === 'cancel') { toggleEdit(false); $('[data-act="edit"]').focus({ preventScroll: true }); }
    else if (act) decide(act);
  });
  $('#editForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const command = $('#editInput').value.trim();
    if (command) decide('edit', command);
  });
  $('#editForm').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { toggleEdit(false); $('[data-act="edit"]').focus({ preventScroll: true }); }
  });
  $('#again').addEventListener('click', reset);
  // A reader who tabs ahead of the scroll must never land on something still invisible.
  $('#stage').addEventListener('focusin', () => {
    if (live && !reached) scrollTo({ top: top.turn + (height.turn - H) * 0.72, behavior: 'instant' });
  });
}

const reveal = (node, on) => { node.style.opacity = on ? '' : '0'; };
const grow = (request, amount) => { $('.tape', request).style.clipPath = amount >= 1 ? '' : `inset(0 ${(1 - amount) * 100}% 0 0)`; reveal($('.delta', request), amount > 0.97); };
const setReturn = (n, amount) => {
  row(`return${n}`).style.strokeDashoffset = 1 - amount;
  row(`arrow${n}`).style.opacity = amount > 0.98 ? 1 : 0;
};

/** The line that carries a result into the next request: out of the mark, down the margin, into the bar. */
function drawReturns() {
  const box = $('#trace').getBoundingClientRect();
  const connect = (n, mark, request) => {
    if (!mark || request.hidden) return row(`return${n}`).setAttribute('d', '');
    const from = mark.getBoundingClientRect();
    const to = $('.tape', request).getBoundingClientRect();
    const x = Math.round(from.right - box.left), y = Math.round(from.top + from.height / 2 - box.top) + 0.5;
    const right = Math.round(box.width) - 0.5;
    const end = Math.round(to.right - box.left) + 5, endY = Math.round(to.top + to.height / 2 - box.top) + 0.5;
    row(`return${n}`).setAttribute('d', `M${x} ${y}H${right}V${endY}H${end + 9}`);
    row(`arrow${n}`).setAttribute('d', `M${end} ${endY}l10 -5v10z`);
  };
  connect(1, $('#mark1'), req2);
  connect(2, row('mark2'), req3);
  if (!live) { setReturn(1, 1); setReturn(2, 1); }
}

function playTurn(y) {
  const start = top.turn - H * 0.3;
  const p = clamp((y - start) / (height.turn - H * 0.7));
  grow(req1, ease(seg(p, 0.02, 0.2)));
  reveal($('.req__name', req1), p > 0.02);
  reveal(row('row1a'), p > 0.22);
  reveal(row('row1b'), p > 0.29);
  setReturn(1, seg(p, 0.33, 0.47));
  reveal($('.req__name', req2), p > 0.42);
  grow(req2, ease(seg(p, 0.42, 0.55)));
  reveal(row('row2a'), p > 0.58);
  reached = p > 0.64;
  reveal(confirmBox, reached);
  confirmBox.style.pointerEvents = reached ? '' : 'none';
  if (!picked && !decision) select(p > 0.42 ? 2 : 1);
  reveal($('#ctx'), p > 0.06);
}

/* ---- Rules --------------------------------------------------------------------------------- */

const loopMarks = $$('.loop__moments, .loop__who, .loop__body');
let moment = -1;
const momentAt = (i) => top.rules + ((i + 0.5) / 5) * (height.rules - H);

function setMoment(i) {
  if (i === moment) return;
  moment = i;
  $$('[data-moment]').forEach((button, n) => button.setAttribute('aria-pressed', String(n === i)));
  $$('[data-rule]').forEach((article, n) => { article.hidden = n !== i; });
  $('#toml').classList.toggle('on', i === 4);
}

function bindRules() {
  if (!live) return;
  setMoment(0);
  $$('[data-moment]').forEach((button, i) => {
    button.addEventListener('click', () => scrollTo({ top: momentAt(i) }));
    button.addEventListener('focus', () => { if (button.matches(':focus-visible')) scrollTo({ top: momentAt(i), behavior: 'instant' }); });
  });
}

function drawLoop(loop, amount, progress) {
  if (amount < 0.9) return;
  const r = loop.width / 2;
  const cx = loop.left + r, cy = loop.top + r;
  const spot = (degrees, radius) => {
    const a = (degrees * Math.PI) / 180;
    return [cx + Math.sin(a) * radius, cy - Math.cos(a) * radius];
  };
  ctx.save();
  ctx.globalAlpha = seg(amount, 0.9, 1);
  ctx.strokeStyle = ctx.fillStyle = INK;
  for (let i = 0; i < 5; i++) {
    ctx.lineWidth = i === moment ? 3 : 1;
    ctx.beginPath();
    ctx.moveTo(...spot(i * 72, r - (i === moment ? 26 : 18)));
    ctx.lineTo(...spot(i * 72, r + 8));
    ctx.stroke();
  }
  for (const degrees of [36, 108]) {
    const [x, y] = spot(degrees, r);
    ctx.fillStyle = PAPER;
    ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.fillStyle = INK;
  const angle = progress * 360 - 36;
  const [x, y] = spot(angle, r);
  ctx.translate(x, y);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.fillRect(-7, -7, 14, 14);
  ctx.restore();
}

/* ---- The kernel: one tick per line of sv-core ----------------------------------------------- */

const fig = $('#fig');
const ticks = $('#ticks');
const pen = ticks.getContext('2d');
const lineRange = $('#lineRange');
let code = null, cells = null, chosen = -1, printed = -1;

function loadKernel() {
  const observer = new IntersectionObserver(async ([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    const data = await (await fetch(`${base}kernel.json`)).json();
    code = data.files.flatMap(({ name, lines }) => lines.map((source, i) => ({ name, n: i + 1, source, ref: data.ref, count: lines.length })));
    lineRange.max = code.length;
    layoutKernel();
    invalidate();
  }, { rootMargin: '150% 0px' });
  observer.observe(section.kernel);
}

function layoutKernel() {
  if (!code || !fig.clientWidth) return;
  const w = fig.clientWidth, h = fig.clientHeight - 14;
  const dpr = devicePixelRatio || 1;
  ticks.width = Math.round(w * dpr);
  ticks.height = Math.round(fig.clientHeight * dpr);
  const columns = clamp(Math.round(w / 112), 4, 13);
  // Find the widest row pitch, in whole device pixels, that still fits every line.
  for (let px = 12; px >= 1; px--) {
    const pitch = px / dpr;
    const rows = Math.floor(h / pitch);
    const head = Math.ceil(17 / pitch);
    const out = [];
    let column = 0, r = 0;
    for (const line of code) {
      if (line.n === 1) {
        if (r) r += Math.ceil(8 / pitch);
        if (r + head + 6 > rows) { column++; r = 0; }
        r += head;
      }
      if (r >= rows) { column++; r = 0; }
      out.push({ column, r: r++ });
    }
    if (column < columns || px === 1) {
      const gap = w > 700 ? 14 : 8;
      cells = { out, pitch, px, dpr, rows, count: column + 1, gap, width: (w - gap * column) / (column + 1) };
      break;
    }
  }
  printed = -1;
}

function drawKernel(amount) {
  if (!cells) return;
  const count = Math.round(code.length * amount);
  if (count === printed) return;
  printed = count;
  const { out, pitch, px, dpr, width, gap } = cells;
  const perChar = width / 100;
  const thick = Math.max(1, Math.round(px * 0.45)) / dpr;
  pen.setTransform(dpr, 0, 0, dpr, 0, 0);
  pen.clearRect(0, 0, fig.clientWidth, fig.clientHeight);
  pen.font = `400 ${width > 100 ? 11 : 8.5}px ${MONO}`;
  for (let i = 0; i < count; i++) {
    const line = code[i];
    const x = out[i].column * (width + gap), y = out[i].r * pitch;
    if (line.n === 1) {
      pen.fillStyle = INK;
      pen.fillText(width > 100 ? `${line.name}  ${line.count}` : line.name, x, y - 5);
    }
    const body = line.source.trimEnd();
    const indent = body.length - body.trimStart().length;
    if (body.length === indent) continue;
    pen.fillStyle = body.startsWith('//', indent) ? '#A3A29B' : INK;
    pen.fillRect(x + indent * perChar, y, Math.max(perChar, (Math.min(body.length, 100) - indent) * perChar), thick);
  }
  if (chosen >= 0 && chosen < count) {
    const { column, r } = out[chosen];
    pen.fillStyle = INK;
    pen.fillRect(column * (width + gap) - 5, r * pitch - 2, width + 10, Math.max(5, thick + 4));
  }
}

function chooseLine(i) {
  if (!code || i === chosen || i < 0) return;
  chosen = i;
  const line = code[i];
  lineRange.value = i + 1;
  lineRange.setAttribute('aria-valuetext', `${line.name} ${line.n}: ${line.source.trim()}`);
  $('#codeAt').textContent = `${line.name}:${line.n}`;
  $('#codeText').textContent = line.source.trim() || ' ';
  $('#codeLink').href = `https://github.com/shin4/starvessel/blob/${line.ref}/crates/sv-core/src/${line.name}#L${line.n}`;
  printed = -1;
  invalidate();
}

function bindKernel() {
  const find = (event) => {
    if (!cells) return -1;
    const box = ticks.getBoundingClientRect();
    const column = Math.floor((event.clientX - box.left) / (cells.width + cells.gap));
    const r = (event.clientY - box.top) / cells.pitch;
    let best = -1, distance = 14 / cells.pitch;
    cells.out.forEach((cell, i) => {
      if (cell.column !== column) return;
      const off = Math.abs(cell.r - r);
      if (off < distance) { distance = off; best = i; }
    });
    return best;
  };
  ticks.addEventListener('pointermove', (event) => chooseLine(find(event)));
  ticks.addEventListener('pointerdown', (event) => chooseLine(find(event)));
  ticks.addEventListener('click', (event) => {
    if (matchMedia('(hover: hover)').matches && find(event) >= 0) open($('#codeLink').href, '_blank', 'noopener');
  });
  lineRange.addEventListener('input', () => chooseLine(Number(lineRange.value) - 1));
  lineRange.addEventListener('keydown', (event) => { if (event.key === 'Enter') $('#codeLink').click(); });
}

/* ---- The 30-second film -------------------------------------------------------------------- */

const player = $('#player');

function bindPlayer() {
  // Keep native controls inert too. WebKit prepares them even in a closed dialog.
  const frame = $('.player__frame', player);
  const video = $('video', $('template', frame).content);
  const cover = $('button', frame);
  const poster = $('img', cover);
  const fallback = $('a', frame);
  const play = async () => {
    try {
      await video.play();
      cover.hidden = true;
      video.inert = false;
      video.focus({ preventScroll: true });
    } catch (error) {
      if (!player.open || error.name === 'AbortError') return;
      // A README navigation doesn't always carry permission to play with sound.
      if (error.name === 'NotAllowedError') {
        poster.src = poster.dataset.src;
        video.inert = true;
        cover.hidden = false;
        cover.focus({ preventScroll: true });
      } else {
        fallback.hidden = false;
      }
    }
  };
  const open = () => {
    if (player.open) return;
    if (drawer.open) drawer.close();
    frame.prepend(video);
    player.showModal();
    video.src = fallback.href;
    play();
  };
  for (const link of $$('.watch')) {
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      open();
    });
  }
  cover.addEventListener('click', play);
  video.addEventListener('error', () => {
    if (player.open) fallback.hidden = false;
  });
  $('.player__head button', player).addEventListener('click', () => player.close());
  player.addEventListener('click', (event) => {
    if (event.target === player) player.close();
  });
  player.addEventListener('close', () => {
    if (player.open) return;
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    video.inert = false;
    cover.hidden = fallback.hidden = true;
    if (location.hash === '#demo') history.replaceState(history.state, '', location.pathname + location.search);
  });
  const sync = () => {
    if (location.hash === '#demo') open();
    else if (player.open) player.close();
  };
  addEventListener('hashchange', sync);
  sync();
}

/* ---- The page's own Porthole ---------------------------------------------------------------- */

const drawer = $('#drawer');

function bindDrawer() {
  const toggle = () => {
    if (drawer.open) return drawer.close();
    fillLedger();
    markToc();
    drawer.showModal();
  };
  $('#pill').addEventListener('click', toggle);
  $('#drawerClose').addEventListener('click', () => drawer.close());
  drawer.addEventListener('click', (event) => {
    if (event.target === drawer || event.target.closest('.drawer__toc a')) drawer.close();
  });
  addEventListener('keydown', (event) => {
    if (player.open) return;
    if ((event.metaKey || event.ctrlKey) && event.key === '.') { event.preventDefault(); toggle(); }
  });
}

/** Counts what the browser really loaded, so the number below is a measurement and not a claim. */
function fillLedger() {
  const seen = new Map();
  for (const entry of [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]) {
    const url = new URL(entry.name, location.href);
    const key = url.origin + url.pathname;
    // An interrupted video range can report zero bytes even after playback started.
    const movie = url.pathname.endsWith('.mp4');
    const previous = movie && seen.get(key);
    seen.set(key, {
      url, size: (previous?.size || 0) + (entry.encodedBodySize || 0),
      partial: movie && (previous?.partial || !entry.encodedBodySize),
    });
  }
  const files = [...seen.values()].sort((a, b) => b.size - a.size);
  const size = (bytes, partial) => {
    if (partial && !bytes) return text.unknown;
    return `${partial ? '≥ ' : ''}${(bytes / 1024).toFixed(1)} KB`;
  };
  const total = files.reduce((sum, file) => sum + file.size, 0);
  $('#ledgerSum').textContent = `${files.length} ${text.files} ${size(total, files.some((file) => file.partial))}`;
  $('#ledgerThird').textContent = files.filter((file) => file.url.origin !== location.origin).length;
  $('#ledger').replaceChildren(...files.map((file) => el('li', {},
    el('span', { textContent: file.url.pathname.split('/').pop() || 'index.html' }),
    el('span', { textContent: size(file.size, file.partial) }))));
}

function markToc() {
  const middle = scrollY + H / 2;
  $$('.drawer__toc a').forEach((link, i) => {
    const id = scenes[i];
    const now = middle >= section[id].offsetTop && middle < section[id].offsetTop + section[id].offsetHeight;
    link.className = now ? 'is-now' : section[id].offsetTop + section[id].offsetHeight <= middle ? 'is-read' : '';
    if (now) link.setAttribute('aria-current', 'true'); else link.removeAttribute('aria-current');
  });
}

function drawPill() {
  const height = root.scrollHeight;
  $('.pill__read').style.width = `${(scrollY / height) * 100}%`;
  $('.pill__now').style.left = `${(scrollY / height) * 100}%`;
  $('.pill__now').style.width = `${Math.max(4, (innerHeight / height) * 100)}%`;
  $('#pillDot').hidden = !(reached && !decision);
}

/* ---- Every frame ---------------------------------------------------------------------------- */

let pending = 0, last = 0;
function invalidate() { if (!pending) pending = requestAnimationFrame(frame); }

function frame(now) {
  pending = 0;
  const dt = Math.min(50, now - last || 16);
  last = now;
  if (!live) { drawKernel(1); return drawPill(); }

  // Read the layout first, then write.
  const y = scrollY;
  const enter = (id) => clamp((y - (top[id] - H)) / H);
  const inApp = enter('app'), landing = ease(seg(inApp, 0, 0.82)), inRules = enter('rules'), inKernel = enter('kernel'), inLimits = enter('limits');
  const ending = clamp(enter('download') * 1.02);
  const frameBox = shotFrame();
  const loopBox = $('#loop').getBoundingClientRect();
  const figBox = fig.getBoundingClientRect();
  const listBox = $('#list').getBoundingClientRect();
  const slotBox = $('#slot').getBoundingClientRect();
  const bars = [req1, req2].map((request) => $('.track', request).getBoundingClientRect());

  let busy = false;
  openedAt ||= now;
  const opening = y > H * 0.5 ? 1 : easeOut(clamp((now - openedAt) / 900));
  if (opening < 1) busy = true;
  busy = moveHole(dt) || busy;

  // 1 and 2. The Porthole. Its top point settles while its radius runs to infinity: the rim becomes the ruler.
  const through = clamp(y / (top.turn * 0.96));
  const settle = ease(through);
  const r0 = Math.max(1, heroRing.r * opening);
  const curve = (1 - through) ** 2.2 / r0;
  const bandY = Math.max(NAV, rulerY - Math.max(0, y - (top.app - H)));
  let edge = {
    x: lerp(heroRing.x + hole.x, W / 2, settle),
    y: lerp(heroRing.y + hole.y + (heroRing.r - r0), bandY, settle),
    c: curve,
    len: curve > 1e-5 ? Math.min(Math.PI / curve, W * 2.4) : W * 0.6,
    d: lerp((2 * Math.PI * r0) / 128, unit, settle),
    v: lerp(64 + hole.x / 40, (W / 2 - margin) / unit, settle),
    tick: lerp(tickScale, 1, settle), label: 1, flip: 1, wrap: through === 0 ? 1 : 0,
  };
  // 8. The same circle, closing again.
  if (ending > 0) {
    const close = ending ** 2.2 / endRing.r;
    edge = {
      x: lerp(W / 2, endRing.x, ease(ending)), y: lerp(NAV, endRing.y, ease(ending)), c: close,
      len: close > 1e-5 ? Math.min(Math.PI / close, W * 2.4) : W * 0.6,
      d: lerp(unit, (2 * Math.PI * endRing.r) / 128, ease(ending)), v: 64,
      tick: tickScale * ending, label: ending, flip: 1, wrap: 1,
    };
  }

  // 4 to 7. In between, the line leaves the rim: into the screenshot, round the loop, over the code, onto the list.
  const flat = { c: 0, label: 0, flip: 1, wrap: 1, v: 0, d: unit / 2 };
  const imageUnit = 22.63 * frameBox.scale;
  const half = (frameBox.right - frameBox.x) / 2;
  const radius = loopBox.width / 2;
  let line = edge;
  if (ending === 0) {
    line = mix(line, { ...flat, x: frameBox.x + half, y: frameBox.y + inShot.ruler * frameBox.scale, len: half, d: imageUnit, v: half / imageUnit, tick: 0.5, label: 0, flip: -1, wrap: 0 }, landing);
    if (landing > 0) line = { ...line, label: clamp(1 - landing * 2.6) }; // Gone before the ticks flip over.
    line = mix(line, { ...flat, x: loopBox.left + radius, y: loopBox.top, c: 1 / radius, len: Math.PI * radius, d: (2 * Math.PI * radius) / 100, v: 0, tick: 0.6 }, ease(inRules));
    line = mix(line, { ...flat, x: W / 2, y: figBox.top - 12, len: figBox.width / 2, tick: 0.6 }, ease(inKernel));
    line = mix(line, { ...flat, x: W / 2, y: Math.max(NAV, listBox.top), len: lerp(W * 0.6, listBox.width / 2, seg(listBox.top, NAV, NAV + 160)), tick: 0 }, ease(inLimits));
  }

  // Ground: black outside, paper inside.
  ctx.globalAlpha = 1;
  ctx.fillStyle = BLACK;
  ctx.fillRect(0, 0, W, canvas.clientHeight);
  if (y < H) {
    ctx.strokeStyle = ctx.fillStyle = '#F4F3EF';
    const size = portrait ? 16 : 20;
    ctx.font = `400 ${size}px ${SANS}`;
    ctx.lineWidth = 1.5;
    const ty = NAV + (portrait ? 40 : 62) - y;
    ctx.beginPath();
    ctx.arc(margin + 6, ty - size * 0.34, 5.5, 0, 7);
    ctx.stroke();
    ctx.fillText(text.thinking, margin + 24, ty);
  }
  ctx.save();
  traceWindow(edge);
  ctx.fillStyle = PAPER;
  ctx.fill();
  if (y < H) {
    ctx.clip();
    drawInside(y, clamp(1 - through * 2.4) * opening);
  }
  ctx.restore();
  // Once it has landed, the ruler in the screenshot is the line.
  if (inApp < 0.97 || inRules > 0) drawLine(line);

  const ruleProgress = clamp((y - top.rules) / (height.rules - H));
  for (const node of loopMarks) node.style.opacity = seg(inRules, 0.86, 1) * (1 - seg(inKernel, 0, 0.12));
  if (inRules > 0 && inKernel < 1) {
    setMoment(clamp(Math.floor(ruleProgress * 5), 0, 4));
    drawLoop(loopBox, inRules * (1 - seg(inKernel, 0, 0.12)), ruleProgress);
  }
  if (ending > 0) {
    ctx.fillStyle = SIGNAL;
    ctx.beginPath();
    ctx.arc(slotBox.left + slotBox.width / 2, slotBox.top + slotBox.height / 2, (slotBox.width / 2) * ease(seg(ending, 0.55, 1)), 0, 7);
    ctx.fill();
  }

  // Requests 1 and 2 leave the trace and land on their own picture in the screenshot.
  const flying = inApp > 0 && inApp < 0.97;
  [req1, req2].forEach((request, i) => {
    $('.track', request).style.visibility = inApp > 0 ? 'hidden' : '';
    const fly = row(`fly${i + 1}`);
    fly.style.display = flying ? 'block' : 'none';
    if (!flying) return;
    const x = lerp(bars[i].left, frameBox.x, landing), top = lerp(bars[i].top, frameBox.y + inShot.bars[i] * frameBox.scale, landing);
    fly.style.transform = `translate(${x}px, ${top}px) scale(${lerp(1, imageUnit / unit, landing)}, ${lerp(1, (24 * frameBox.scale) / bars[i].height, landing)})`;
  });
  shot.style.opacity = seg(inApp, 0.8, 0.97);
  $('#stage').style.opacity = 1 - seg(inApp, 0, 0.32);
  $('.turn__ask').style.opacity = 1 - seg(inApp, 0.1, 0.3);

  if (y > top.turn - H && y < top.app + H) {
    playTurn(y);
    busy = playDecision(now) || busy;
  }
  if (inKernel > 0.2) drawKernel(ease(clamp((y - (top.kernel - H * 0.55)) / (H * 0.95))));
  drawPill();
  if (busy) invalidate();
}

/* ---- Start ---------------------------------------------------------------------------------- */

if (!isMac) for (const key of $$('[data-key]')) key.textContent = 'Ctrl+.';
if (/Win/.test(navigator.platform || navigator.userAgent)) $('[data-os="win"]').dataset.first = '';
bindTurn();
bindRules();
bindKernel();
bindDrawer();
bindPlayer();
loadKernel();
if (live) bindHole();
measure();
addEventListener('scroll', invalidate, { passive: true });
addEventListener('resize', measure);
document.fonts.ready.then(measure);
shot.addEventListener('load', measure);
// Same test as the inline script in the head. Don't interrupt typing or video playback.
matchMedia('(prefers-reduced-motion: no-preference) and (min-height: 520px)').addEventListener('change', () => { if (!player.open && document.activeElement?.tagName !== 'INPUT') location.reload(); });
