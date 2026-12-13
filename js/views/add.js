// 新增／編輯紀錄的面板：食物、運動、體重、體組成
import * as store from '../store.js';
import { state } from '../store.js';
import { weightFor } from '../calc.js';
import { EXERCISE_GROUPS, estimateKcal, exerciseType } from '../exercises.js';
import { loadFoods, foodsReady, scale, searchFoods } from '../foods.js';
import { icon } from '../icons.js';
import { bindSegmented, confirmWarnings, fieldError, openSheet, toast } from '../ui.js';
import { addDays, diffDays, esc, fmt, fmt1, formatDateLong, html, parseNum, raw, round1, setHTML, todayStr, uid } from '../util.js';
import * as V from '../validate.js';

// ---------- 共用 ----------
export function activeMeals() {
  return state.settings.meals.filter((m) => !m.archived);
}

export function mealName(id) {
  return state.settings.meals.find((m) => m.id === id)?.name || '其他';
}

/** 預設餐次：預設名稱依時間判斷，否則用上次選的 */
function guessMeal() {
  const meals = activeMeals();
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  const byName = (n) => meals.find((m) => m.name === n)?.id;
  const guess = h < 10.5 ? byName('早餐') : h < 14.5 ? byName('午餐') : h < 17 ? byName('點心') : h < 21 ? byName('晚餐') : byName('點心');
  return guess || (meals.some((m) => m.id === state.settings.lastMealId) ? state.settings.lastMealId : meals[0]?.id);
}

function mealChips(selected) {
  return html`<div class="chips" data-seg="meal" role="group" aria-label="餐次">
    ${activeMeals().map(
      (m) => html`<button type="button" data-v="${m.id}" class="${m.id === selected ? 'on' : ''}" aria-pressed="${m.id === selected}">${m.name}</button>`,
    )}
  </div>`;
}

function macroLine(x) {
  return `蛋白質 ${fmt1(x.protein)} g · 碳水 ${fmt1(x.carb)} g`;
}

function readNum(root, name) {
  return parseNum(root.querySelector(`[name="${name}"]`)?.value);
}

function showErrors(root, errors, fields) {
  for (const f of fields) {
    const input = root.querySelector(`[name="${f}"]`);
    if (input) fieldError(input, errors[f]);
  }
  const first = fields.find((f) => errors[f]);
  if (first) root.querySelector(`[name="${first}"]`)?.focus();
}

function dateField(date) {
  return html`<div class="field">
    <label for="f-date">日期</label>
    <input id="f-date" name="date" type="date" value="${date}" max="${todayStr()}" required>
  </div>`;
}

// ---------- 新增選單（中間的 ＋） ----------
export function openAddMenu(date = todayStr()) {
  const items = [
    { key: 'food', label: '食物', icon: 'food' },
    { key: 'exercise', label: '運動', icon: 'exercise' },
    { key: 'weight', label: '體重', icon: 'weight' },
    { key: 'bodycomp', label: '體脂／肌肉量', icon: 'bodycomp' },
  ];
  const sheet = openSheet({
    title: date === todayStr() ? '新增紀錄' : `新增到 ${formatDateLong(date)}`,
    compact: true,
    render(body) {
      setHTML(
        body,
        html`<div class="list">
          ${items.map((it) => html`<button type="button" class="row" data-k="${it.key}">${icon(it.icon, 'accent')}<span class="grow">${it.label}</span>${icon('chevronRight', 'chev')}</button>`)}
        </div>`,
      );
      body.addEventListener('click', (e) => {
        const k = e.target.closest('[data-k]')?.dataset.k;
        if (!k) return;
        sheet.close();
        if (k === 'food') openFoodSheet({ date });
        if (k === 'exercise') openExerciseSheet({ date });
        if (k === 'weight') openWeightSheet({ date });
        if (k === 'bodycomp') openBodyCompSheet({ date });
      });
    },
  });
  sheet.el.classList.add('compact');
}

// ---------- 食物 ----------
function favoriteFor(name, per100) {
  return state.favorites.find(
    (f) => f.name === name && (per100 ? f.per100 && f.per100.kcal === per100.kcal && f.per100.protein === per100.protein : !f.per100),
  );
}

function recentFoods(limit = 15) {
  const seen = new Set();
  const out = [];
  const logs = [...state.foodLogs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  for (const l of logs) {
    const key = `${l.name}|${l.kcal}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (favoriteFor(l.name, l.per100)) continue;
    out.push(l);
    if (out.length >= limit) break;
  }
  return out;
}

function amountText(x) {
  if (x.grams) return `${fmt1(x.grams)} g`;
  if (x.servings && x.servings !== 1) return `${fmt1(x.servings)} 份`;
  return '1 份';
}

function addFoodLog({ date, mealId, item }) {
  const log = {
    id: uid(),
    date,
    mealId,
    name: item.name,
    grams: item.grams ?? null,
    servings: item.servings ?? null,
    kcal: item.kcal,
    protein: item.protein,
    carb: item.carb,
    per100: item.per100 || null,
    base: item.base || null, // 以「份」為單位的常吃食物：每份的營養素
    createdAt: new Date().toISOString(),
  };
  store.put('foodLogs', log);
  store.saveSettings({ lastMealId: mealId });
  return log;
}

function undoableAdded(log) {
  toast(`已加入${mealName(log.mealId)}：${log.name}`, {
    label: '復原',
    onClick: () => store.remove('foodLogs', log.id),
  });
}

export function openFoodSheet({ date, mealId }) {
  // sel：標籤牆上已選取、還沒加入的項目（key → { src, item }）
  const ctx = { date, mealId: mealId || guessMeal(), query: '', added: 0, sel: new Map(), manualOpen: false };
  const sheet = openSheet({ title: '新增食物', render: (body, sh) => searchScreen(body, sh, ctx) });
  return sheet;
}

function setSearchHeader(sh, ctx) {
  sh.setHeader({
    title: '新增食物',
    left: { label: ctx.added ? '完成' : '取消', strong: !!ctx.added, onClick: () => sh.close() },
  });
}

function searchScreen(body, sh, ctx) {
  setSearchHeader(sh, ctx);
  ctx.stats = favStats();
  setHTML(
    body,
    html`${mealChips(ctx.mealId)}
      <div class="search omni">${icon('search')}<input type="search" name="q" placeholder="搜尋常吃、食物資料庫" value="${ctx.query}" enterkeyhint="search" autocomplete="off" aria-label="搜尋食物">
        <button type="button" class="omni-clear" data-clear aria-label="清除搜尋" ${ctx.query ? '' : 'hidden'}>${icon('close')}</button>
        <button type="button" class="omni-manual" data-manual-toggle aria-expanded="${ctx.manualOpen}">${icon('pencil')}手動輸入</button>
      </div>
      <div class="manual-box" data-manual-box ${ctx.manualOpen ? '' : 'hidden'}>
        <div class="form quick-manual">
          <div class="field"><input class="wide" name="name" type="text" placeholder="名稱，例如：超商雞胸肉" value="${ctx.query.trim()}" autocomplete="off" aria-label="名稱"></div>
          <div class="field"><label for="qm-kcal">熱量</label><input id="qm-kcal" name="kcal" type="text" inputmode="decimal" placeholder="0" autocomplete="off"><span class="unit">大卡</span></div>
          <div class="field"><label for="qm-p">蛋白質</label><input id="qm-p" name="protein" type="text" inputmode="decimal" placeholder="0" autocomplete="off"><span class="unit">g</span></div>
          <div class="field"><label for="qm-c">碳水</label><input id="qm-c" name="carb" type="text" inputmode="decimal" placeholder="0" autocomplete="off"><span class="unit">g</span></div>
        </div>
        <div class="qm-actions">
          <button type="button" class="link" data-manual-more>更多選項（份量、存成常吃）</button>
          <button type="button" class="btn-primary" data-quick-manual>加入</button>
        </div>
      </div>
      <div data-results></div>
      <div class="basket-space" data-basket-space hidden></div>
      <div class="basket" data-basket hidden></div>`,
  );
  const input = body.querySelector('[name=q]');
  const results = body.querySelector('[data-results]');
  const clear = body.querySelector('[data-clear]');
  const refresh = () => renderResults(results, ctx);
  ctx.refresh = refresh;

  bindSegmented(body, (seg, v) => {
    if (seg !== 'meal') return;
    ctx.mealId = v;
    withFlip(results, refresh);
    renderBasket(body, ctx);
  });
  bindQuickManual(body, sh, ctx);
  bindResults(results, body, sh, ctx);

  const update = () => {
    ctx.query = input.value;
    clear.hidden = !ctx.query;
    if (ctx.manualOpen) body.querySelector('.quick-manual [name=name]').value = ctx.query.trim();
    refresh();
  };
  input.addEventListener('input', update);
  clear.addEventListener('click', () => {
    input.value = '';
    update();
    input.focus();
  });
  body.querySelector('[data-manual-toggle]').addEventListener('click', () => setManualOpen(body, ctx, !ctx.manualOpen));
  body.querySelector('[data-basket]').addEventListener('click', (e) => {
    if (e.target.closest('[data-basket-clear]')) {
      ctx.sel.clear();
      refresh();
      renderBasket(body, ctx);
    }
    if (e.target.closest('[data-basket-add]')) commitSelection(results, body, sh, ctx);
  });
  refresh();
  renderBasket(body, ctx);
  if (!foodsReady()) loadFoods().then(refresh, refresh);
}

function setManualOpen(body, ctx, open) {
  ctx.manualOpen = open;
  body.querySelector('[data-manual-box]').hidden = !open;
  body.querySelector('[data-manual-toggle]').setAttribute('aria-expanded', String(open));
  ctx.refresh();
  if (!open) return;
  const name = body.querySelector('.quick-manual [name=name]');
  if (ctx.query.trim()) name.value = ctx.query.trim();
  (name.value ? body.querySelector('.quick-manual [name=kcal]') : name).focus();
}

// ---------- 常吃標籤牆 ----------
/** 比對常吃與紀錄用的 key（與 favoriteFor 的判斷一致） */
function favKey(name, per100) {
  return per100 ? `${name}|${per100.kcal}|${per100.protein}` : `${name}|`;
}

/** 近 60 天每個食物在各餐次吃過幾次、最後一次是哪天 */
function favStats() {
  const since = addDays(todayStr(), -60);
  const map = new Map();
  for (const l of state.foodLogs) {
    if (l.date < since) continue;
    const k = favKey(l.name, l.per100);
    let s = map.get(k);
    if (!s) map.set(k, (s = { byMeal: {}, total: 0, last: '' }));
    s.byMeal[l.mealId] = (s.byMeal[l.mealId] || 0) + 1;
    s.total++;
    if (l.date > s.last) s.last = l.date;
  }
  return map;
}

/** 排序分數：這一餐吃過的次數為主，其他餐次與最近程度為輔 */
function favScore(f, stats, mealId) {
  const s = stats.get(favKey(f.name, f.per100));
  const here = s?.byMeal[mealId] || 0;
  const other = (s?.total || 0) - here;
  const used = (f.lastUsedAt || '').slice(0, 10);
  const last = [s?.last || '', used].sort().pop();
  const days = last ? Math.max(0, diffDays(last, todayStr())) : 999;
  return here + other * 0.15 + 3 / (1 + days);
}

function searchTerms(q) {
  return q.toLowerCase().split(/\s+/).filter(Boolean);
}

function matchTerms(x, terms) {
  if (!terms.length) return true;
  const hay = `${x.name} ${amountText(x)}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

/** 把名稱中符合搜尋字的部分加上 <mark> */
function highlight(name, terms) {
  if (!terms.length) return name;
  const lower = name.toLowerCase();
  const on = new Array(name.length).fill(false);
  for (const t of terms) for (let i = lower.indexOf(t); i >= 0; i = lower.indexOf(t, i + 1)) on.fill(true, i, i + t.length);
  let out = '';
  let open = false;
  for (let i = 0; i < name.length; i++) {
    if (on[i] !== open) {
      out += on[i] ? '<mark>' : '</mark>';
      open = on[i];
    }
    out += esc(name[i]);
  }
  return raw(out + (open ? '</mark>' : ''));
}

const recentKey = (r) => `r:${r.name}|${r.kcal}`;

function pill(x, key, ctx, terms, opts = {}) {
  const sel = ctx.sel.get(key);
  const changed = sel && sel.item.kcal !== x.kcal;
  const amt = changed ? amountText(sel.item) : opts.showAmount ? amountText(x) : '';
  return html`<button type="button" class="pill${opts.recent ? ' recent' : ''}${sel ? ' on' : ''}" data-key="${key}" aria-pressed="${sel ? 'true' : 'false'}">${sel ? icon('check', 'p-check') : ''}<span class="p-name">${highlight(x.name, terms)}${amt ? html` <span class="p-amt">${amt}</span>` : ''}</span><span class="p-kcal">${fmt(sel ? sel.item.kcal : x.kcal)}</span></button>`;
}

function dbRow(f, i, terms) {
  return html`<li><button type="button" class="row" data-pick="db" data-i="${i}">
    <div class="grow"><div class="title">${highlight(f.name, terms)}</div><div class="detail">每 100 g · ${fmt(f.per100.kcal)} 大卡 · ${macroLine(f.per100)}</div></div>
    ${icon('chevronRight', 'chev')}
  </button></li>`;
}

function renderResults(root, ctx) {
  const q = ctx.query.trim();
  const terms = searchTerms(q);
  const all = state.favorites;
  const names = all.map((f) => f.name);
  const dup = new Set(names.filter((n, i) => names.indexOf(n) !== i));
  const stats = ctx.stats || favStats();
  const favs = all
    .filter((f) => matchTerms(f, terms))
    .map((f) => ({ f, s: favScore(f, stats, ctx.mealId) }))
    .sort((a, b) => b.s - a.s || a.f.name.localeCompare(b.f.name, 'zh-Hant'))
    .map((x) => x.f);
  const recents = recentFoods().filter((r) => matchTerms(r, terms));
  const db = q && foodsReady() ? searchFoods(q) : [];
  ctx.byKey = new Map([...favs.map((f) => [`f:${f.id}`, f]), ...recents.map((r) => [recentKey(r), r])]);
  ctx.db = db;

  let dbPart = '';
  if (q) {
    if (!foodsReady()) dbPart = html`<p class="note" style="padding: 0 var(--s4)">載入食物資料庫中…</p>`;
    else if (db.length) dbPart = html`<div class="sec-h">食物資料庫</div><ul class="list">${db.map((f, i) => dbRow(f, i, terms))}</ul>`;
    else if (!favs.length && !recents.length) dbPart = html`<p class="note" style="padding: 0 var(--s4)">找不到相符的食物。</p>`;
  }
  const meal = mealName(ctx.mealId);

  setHTML(
    root,
    html`${favs.length
        ? html`<div class="sec-h"><span>常吃<span class="sec-count">${q ? `${favs.length}/${all.length}` : all.length}</span></span>${q ? '' : html`<span>依${meal}常吃排序</span>`}</div>
          <div class="wall">${favs.map((f) => pill(f, `f:${f.id}`, ctx, terms, { showAmount: dup.has(f.name) }))}</div>`
        : ''}
      ${recents.length ? html`<div class="sec-h">最近吃過</div><div class="wall">${recents.map((r) => pill(r, recentKey(r), ctx, terms, { recent: true }))}</div>` : ''}
      ${!q && (favs.length || recents.length) ? html`<p class="wall-hint">點一下選取（可以一次選好幾項）· 長按調整份量</p>` : ''}
      ${!q && !favs.length && !recents.length ? html`<p class="field-note">搜尋食物，或按「手動輸入」填營養標示上的數字。在份量畫面打開「加入常吃」，下次就能一鍵選取。</p>` : ''}
      ${dbPart}
      ${q && !ctx.manualOpen ? html`<div class="sec-h"></div><div class="list"><button type="button" class="row add" data-manual-q>${icon('pencil', 'accent')}<span class="grow">找不到？手動輸入「${q}」</span>${icon('chevronRight', 'chev')}</button></div>` : ''}`,
  );
}

/** 切換餐次或加入後重新排序時，讓標籤滑到新位置 */
function withFlip(root, fn) {
  const before = new Map();
  root.querySelectorAll('.pill').forEach((el) => before.set(el.dataset.key, el.getBoundingClientRect()));
  fn();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !Element.prototype.animate) return;
  root.querySelectorAll('.pill').forEach((el) => {
    const a = before.get(el.dataset.key);
    if (!a) return;
    const b = el.getBoundingClientRect();
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (dx || dy) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2, .8, .2, 1)' });
  });
}

function toggleSel(key, root, body, ctx) {
  if (ctx.sel.has(key)) ctx.sel.delete(key);
  else {
    const src = ctx.byKey.get(key);
    if (!src) return;
    ctx.sel.set(key, { src, item: savedToItem(src) });
  }
  renderResults(root, ctx);
  renderBasket(body, ctx);
}

function renderBasket(body, ctx) {
  const el = body.querySelector('[data-basket]');
  if (!el) return;
  const items = [...ctx.sel.values()];
  el.hidden = !items.length;
  body.querySelector('[data-basket-space]').hidden = !items.length;
  if (!items.length) return;
  const kcal = items.reduce((a, s) => a + s.item.kcal, 0);
  setHTML(
    el,
    html`<div class="grow"><b>已選 ${items.length} 項 · ${fmt(kcal)} 大卡</b><div class="note">${items.map((s) => s.item.name).join('、')}</div></div>
      <button type="button" class="link" data-basket-clear>清除</button>
      <button type="button" class="btn-primary" data-basket-add>加入${mealName(ctx.mealId)}</button>`,
  );
}

function commitSelection(root, body, sh, ctx) {
  const items = [...ctx.sel.values()];
  if (!items.length) return;
  const logs = items.map((s) => addFoodLog({ date: ctx.date, mealId: ctx.mealId, item: s.item }));
  const now = new Date().toISOString();
  for (const s of items) {
    const fav = state.favorites.find((f) => f.id === s.src.id);
    if (fav) store.put('favorites', { ...fav, lastUsedAt: now });
  }
  ctx.sel.clear();
  ctx.added += logs.length;
  setSearchHeader(sh, ctx);
  const kcal = logs.reduce((a, l) => a + l.kcal, 0);
  const label = logs.length === 1 ? logs[0].name : `${logs.length} 項`;
  toast(`已加入${mealName(ctx.mealId)}：${label} · ${fmt(kcal)} 大卡`, {
    label: '復原',
    onClick: () => logs.forEach((l) => store.remove('foodLogs', l.id)),
  });
  ctx.stats = favStats();
  withFlip(root, () => renderResults(root, ctx));
  renderBasket(body, ctx);
}

// 長按打開份量畫面後，放開手指時瀏覽器可能補一個 click 打在新畫面上；把那一下吃掉
let suppressClickUntil = 0;
document.addEventListener(
  'click',
  (e) => {
    if (performance.now() < suppressClickUntil) {
      e.stopPropagation();
      e.preventDefault();
      suppressClickUntil = 0;
    }
  },
  true,
);

/** 標籤：短按選取、長按調整份量；資料庫列與「手動輸入」列 */
function bindResults(root, body, sh, ctx) {
  let lp = null;
  const cancel = () => {
    if (!lp) return;
    clearTimeout(lp.t);
    lp.el.classList.remove('pressing');
    lp = null;
  };
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.pill');
    if (!el || e.button > 0) return;
    el.classList.add('pressing');
    lp = { el, x: e.clientX, y: e.clientY, fired: false };
    lp.t = setTimeout(() => {
      if (!lp) return;
      lp.fired = true;
      el.classList.remove('pressing');
      navigator.vibrate?.(10);
      document.addEventListener('pointerup', () => (suppressClickUntil = performance.now() + 500), { once: true, capture: true });
      openPickAmount(el.dataset.key, sh, ctx);
    }, 450);
  });
  root.addEventListener('pointermove', (e) => {
    if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) cancel();
  });
  root.addEventListener('pointerup', () => {
    if (!lp) return;
    const { el, fired } = lp;
    cancel();
    if (!fired) toggleSel(el.dataset.key, root, body, ctx);
  });
  root.addEventListener('pointercancel', cancel);
  body.addEventListener('scroll', cancel, { passive: true });
  root.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.pill')) e.preventDefault();
  });
  root.addEventListener('click', (e) => {
    // 鍵盤操作標籤（滑鼠、觸控由上面的 pointer 事件處理）
    const p = e.target.closest('.pill');
    if (p) {
      if (e.detail === 0) toggleSel(p.dataset.key, root, body, ctx);
      return;
    }
    const pick = e.target.closest('[data-pick="db"]');
    if (pick) {
      const item = ctx.db[Number(pick.dataset.i)];
      const grams = item.unitGrams || 100;
      sh.render((b) => amountScreen(b, sh, ctx, { name: item.name, per100: item.per100, unitGrams: item.unitGrams, grams }));
      return;
    }
    if (e.target.closest('[data-manual-q]')) {
      setManualOpen(body, ctx, true);
      body.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
}

/** 長按標籤：份量畫面（選取模式），確定後放進已選 */
function openPickAmount(key, sh, ctx) {
  const src = ctx.byKey.get(key);
  if (!src) return;
  const cur = ctx.sel.get(key);
  let a = fromSaved(src);
  if (cur) a = a.per100 ? { ...a, grams: cur.item.grams } : { ...a, servings: cur.item.servings };
  sh.render((b) => amountScreen(b, sh, ctx, a, null, { key, src }));
}

/** 搜尋列旁「手動輸入」展開的表單：填名稱與熱量就能直接加入 */
function bindQuickManual(body, sh, ctx) {
  const box = body.querySelector('.quick-manual');
  const read = () => ({
    name: box.querySelector('[name=name]').value.trim(),
    kcal: readNum(box, 'kcal'),
    protein: readNum(box, 'protein'),
    carb: readNum(box, 'carb'),
  });
  body.querySelector('[data-manual-more]').addEventListener('click', () => {
    const v = read();
    const num = (x) => (x == null || Number.isNaN(x) ? null : x);
    sh.render((b) => manualScreen(b, sh, ctx, { name: v.name, kcal: num(v.kcal), protein: num(v.protein), carb: num(v.carb) }));
  });
  body.querySelector('[data-quick-manual]').addEventListener('click', async () => {
    const v = read();
    const n = { kcal: v.kcal, protein: v.protein ?? 0, carb: v.carb ?? 0 };
    const r = V.checkNutrients(n);
    if (!v.name) r.errors.name = '請輸入名稱';
    showErrors(box, r.errors, ['name', 'kcal', 'protein', 'carb']);
    if (!r.ok()) return;
    if (!(await confirmWarnings(r.warnings))) return;
    const item = { name: v.name, grams: null, servings: null, kcal: Math.round(n.kcal), protein: round1(n.protein), carb: round1(n.carb), per100: null, base: null };
    const log = addFoodLog({ date: ctx.date, mealId: ctx.mealId, item });
    ctx.added++;
    ctx.manualOpen = false;
    ctx.query = '';
    undoableAdded(log);
    sh.render((b) => searchScreen(b, sh, ctx));
  });
  // 開始修改欄位時，清掉該欄的錯誤提示
  box.addEventListener('input', (e) => fieldError(e.target, null));
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input')) body.querySelector('[data-quick-manual]').click();
  });
}

/** 常吃／最近吃過 → 份量畫面的資料 */
function fromSaved(item) {
  if (item.per100) return { name: item.name, per100: item.per100, grams: item.grams || 100 };
  const base = item.base || {
    kcal: item.kcal / (item.servings || 1),
    protein: item.protein / (item.servings || 1),
    carb: item.carb / (item.servings || 1),
  };
  return { name: item.name, base, servings: item.servings || 1, baseGrams: item.grams && !item.servings ? item.grams : null };
}

/** 常吃／最近吃過 → 用預設份量加入時的紀錄內容 */
function savedToItem(src) {
  const a = fromSaved(src);
  const n = a.per100 ? scale(a.per100, a.grams) : computeServings(a.base, a.servings);
  return { name: a.name, per100: a.per100 || null, grams: a.per100 ? a.grams : a.baseGrams, servings: a.per100 ? null : a.servings, base: a.base || null, ...n };
}

function computeServings(base, servings) {
  return {
    kcal: Math.round(base.kcal * servings),
    protein: round1(base.protein * servings),
    carb: round1(base.carb * servings),
  };
}

/**
 * 份量畫面：資料庫食物（克數）或以份計的常吃食物（份數）
 * pick：從標籤牆長按進來時為 { key, src }，按確定只放進「已選」，不直接加入
 */
function amountScreen(body, sh, ctx, a, editing, pick) {
  const byGrams = !!a.per100;
  const value = byGrams ? a.grams : a.servings;
  const chips = byGrams
    ? [
        ...(a.unitGrams ? [[a.unitGrams, `1 份（${fmt(a.unitGrams)} g）`], [a.unitGrams * 2, `2 份`]] : []),
        [100, '100 g'],
        [200, '200 g'],
      ]
    : [[0.5, '半份'], [1, '1 份'], [1.5, '1.5 份'], [2, '2 份']];
  const fav = favoriteFor(a.name, a.per100);

  const back = () => sh.render((b) => searchScreen(b, sh, ctx));
  const save = async () => {
    const amount = readNum(body, 'amount');
    const r = V.checkGrams(amount);
    if (!byGrams && r.errors.grams) r.errors.grams = r.errors.grams.replace('份量', '份數');
    showErrors(body, { amount: r.errors.grams }, ['amount']);
    if (!r.ok()) return;
    if (!(await confirmWarnings(r.warnings))) return;
    const n = byGrams ? scale(a.per100, amount) : computeServings(a.base, amount);
    const item = {
      name: a.name,
      per100: a.per100 || null,
      base: a.base || null,
      grams: byGrams ? amount : a.baseGrams ? round1(a.baseGrams * amount) : null,
      servings: byGrams ? null : amount,
      ...n,
    };
    const wantFav = body.querySelector('[name=fav]')?.checked;
    syncFavorite(item, wantFav, byGrams ? amount : null);
    if (pick) {
      ctx.sel.set(pick.key, { src: pick.src, item });
      back();
      return;
    }
    if (editing) {
      store.put('foodLogs', { ...editing, ...item, mealId: ctx.mealId });
      toast('已儲存');
      sh.close();
      return;
    }
    const log = addFoodLog({ date: ctx.date, mealId: ctx.mealId, item });
    ctx.added++;
    ctx.query = '';
    undoableAdded(log);
    back();
  };

  const okLabel = editing ? '儲存' : pick ? '選取' : '加入';
  const picked = pick && ctx.sel.has(pick.key);
  sh.setHeader({
    title: editing ? '編輯' : '份量',
    left: editing ? { label: '取消', onClick: () => sh.close() } : { label: '‹ 返回', onClick: back },
    right: { label: okLabel, strong: true, onClick: save },
  });

  setHTML(
    body,
    html`${mealChips(ctx.mealId)}
      <div class="card">
        <div class="title" style="font-weight:600">${a.name}</div>
        <div class="note">${byGrams ? `每 100 g：${fmt(a.per100.kcal)} 大卡 · ${macroLine(a.per100)}` : `每份：${fmt(a.base.kcal)} 大卡 · ${macroLine(a.base)}`}</div>
      </div>
      <div class="form">
        <div class="field">
          <label for="f-amount">${byGrams ? '份量' : '份數'}</label>
          <input id="f-amount" name="amount" type="text" inputmode="decimal" value="${fmt1(value)}" autocomplete="off" data-autofocus>
          <span class="unit">${byGrams ? 'g' : '份'}</span>
        </div>
      </div>
      <div class="chips" data-amount-chips>${chips.map(([v, l]) => html`<button type="button" data-v="${v}">${l}</button>`)}</div>
      <div class="card">
        <div class="card-label">這次吃的</div>
        <div class="mid" data-out-kcal></div>
        <div class="sub" data-out-macro></div>
      </div>
      <div class="form">
        <div class="field">
          <label for="f-fav">加入常吃</label>
          <label class="switch"><input id="f-fav" type="checkbox" name="fav" ${fav ? 'checked' : ''}><span></span></label>
        </div>
      </div>
      ${editing ? deleteRow() : ''}
      <div class="actions">
        <button type="button" class="btn-primary" data-save>${pick ? (picked ? '更新份量' : '選取這個份量') : okLabel}</button>
        ${picked ? html`<button type="button" class="btn-secondary" data-unpick>取消選取</button>` : ''}
      </div>`,
  );
  body.querySelector('[data-unpick]')?.addEventListener('click', () => {
    ctx.sel.delete(pick.key);
    back();
  });

  const input = body.querySelector('[name=amount]');
  const update = () => {
    const v = parseNum(input.value);
    const ok = v != null && !Number.isNaN(v) && v > 0;
    const n = ok ? (byGrams ? scale(a.per100, v) : computeServings(a.base, v)) : null;
    body.querySelector('[data-out-kcal]').innerHTML = n ? `${fmt(n.kcal)}<small>大卡</small>` : '—';
    body.querySelector('[data-out-macro]').textContent = n ? macroLine(n) : '請輸入份量';
  };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => e.key === 'Enter' && save());
  body.querySelector('[data-amount-chips]').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    input.value = fmt1(Number(b.dataset.v)).replace(/,/g, '');
    update();
  });
  bindSegmented(body, (seg, v) => seg === 'meal' && (ctx.mealId = v));
  body.querySelector('[data-save]').addEventListener('click', save);
  if (editing) bindDelete(body, sh, editing);
  update();
}

function syncFavorite(item, want, grams) {
  const existing = favoriteFor(item.name, item.per100);
  if (want && !existing) {
    store.put('favorites', {
      id: uid(),
      name: item.name,
      per100: item.per100 || null,
      grams: item.per100 ? grams : item.grams ?? null,
      servings: item.per100 ? null : 1,
      base: item.per100 ? null : item.base || { kcal: item.kcal / (item.servings || 1), protein: item.protein / (item.servings || 1), carb: item.carb / (item.servings || 1) },
      kcal: item.per100 ? item.kcal : Math.round((item.base?.kcal ?? item.kcal / (item.servings || 1))),
      protein: item.per100 ? item.protein : round1(item.base?.protein ?? item.protein / (item.servings || 1)),
      carb: item.per100 ? item.carb : round1(item.base?.carb ?? item.carb / (item.servings || 1)),
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
    });
  } else if (want && existing && item.per100 && grams) {
    store.put('favorites', { ...existing, grams, ...scale(item.per100, grams), lastUsedAt: new Date().toISOString() });
  } else if (!want && existing) {
    store.remove('favorites', existing.id);
  }
}

/** 手動輸入（也用來編輯手動輸入的紀錄） */
function manualScreen(body, sh, ctx, init, editing) {
  const back = () => sh.render((b) => searchScreen(b, sh, ctx));
  const fav = init.name ? favoriteFor(init.name, null) : null;
  const save = async () => {
    const name = body.querySelector('[name=name]').value.trim();
    const n = { kcal: readNum(body, 'kcal'), protein: readNum(body, 'protein') ?? 0, carb: readNum(body, 'carb') ?? 0 };
    const grams = readNum(body, 'grams');
    const r = V.checkNutrients(n);
    if (!name) r.errors.name = '請輸入名稱';
    if (grams != null && (Number.isNaN(grams) || grams <= 0)) r.errors.grams = '份量要是大於 0 的數字（也可以空白）';
    showErrors(body, r.errors, ['name', 'kcal', 'protein', 'carb', 'grams']);
    if (!r.ok()) return;
    if (!(await confirmWarnings(r.warnings))) return;
    const item = { name, grams: grams ?? null, servings: null, kcal: Math.round(n.kcal), protein: round1(n.protein), carb: round1(n.carb), per100: null, base: null };
    syncFavorite({ ...item, base: { kcal: item.kcal, protein: item.protein, carb: item.carb } }, body.querySelector('[name=fav]').checked);
    if (editing) {
      store.put('foodLogs', { ...editing, ...item, mealId: ctx.mealId });
      toast('已儲存');
      sh.close();
      return;
    }
    const log = addFoodLog({ date: ctx.date, mealId: ctx.mealId, item });
    ctx.added++;
    ctx.query = '';
    undoableAdded(log);
    back();
  };

  sh.setHeader({
    title: editing ? '編輯' : '手動輸入',
    left: editing ? { label: '取消', onClick: () => sh.close() } : { label: '‹ 返回', onClick: back },
    right: { label: editing ? '儲存' : '加入', strong: true, onClick: save },
  });

  const v = (x) => (x == null ? '' : fmt1(x).replace(/,/g, ''));
  setHTML(
    body,
    html`${mealChips(ctx.mealId)}
      <div class="form">
        <div class="field"><input class="wide" name="name" type="text" placeholder="名稱，例如：超商雞胸肉" value="${init.name || ''}" autocomplete="off" aria-label="名稱" data-autofocus></div>
        <div class="field"><label for="f-kcal">熱量</label><input id="f-kcal" name="kcal" type="text" inputmode="decimal" value="${v(init.kcal)}" placeholder="0" autocomplete="off"><span class="unit">大卡</span></div>
        <div class="field"><label for="f-p">蛋白質</label><input id="f-p" name="protein" type="text" inputmode="decimal" value="${v(init.protein)}" placeholder="0" autocomplete="off"><span class="unit">g</span></div>
        <div class="field"><label for="f-c">碳水</label><input id="f-c" name="carb" type="text" inputmode="decimal" value="${v(init.carb)}" placeholder="0" autocomplete="off"><span class="unit">g</span></div>
        <div class="field"><label for="f-g">份量（選填）</label><input id="f-g" name="grams" type="text" inputmode="decimal" value="${v(init.grams)}" placeholder="—" autocomplete="off"><span class="unit">g</span></div>
      </div>
      <p class="field-note">照包裝營養標示填「這次吃的總量」。蛋白質、碳水沒有可以留空。</p>
      <div class="sec-h"></div>
      <div class="form">
        <div class="field">
          <label for="f-fav">存成常吃</label>
          <label class="switch"><input id="f-fav" type="checkbox" name="fav" ${fav ? 'checked' : ''}><span></span></label>
        </div>
      </div>
      ${editing ? deleteRow() : ''}
      <div class="actions"><button type="button" class="btn-primary" data-save>${editing ? '儲存' : '加入'}</button></div>`,
  );
  bindSegmented(body, (seg, val) => seg === 'meal' && (ctx.mealId = val));
  body.querySelector('[data-save]').addEventListener('click', save);
  if (editing) bindDelete(body, sh, editing);
}

function deleteRow() {
  return html`<div class="sec-h"></div><div class="list"><button type="button" class="row danger" data-delete>刪除這筆紀錄</button></div>`;
}

function bindDelete(body, sh, rec, collection = 'foodLogs') {
  body.querySelector('[data-delete]').addEventListener('click', () => {
    const removed = store.remove(collection, rec.id);
    sh.close();
    toast('已刪除', { label: '復原', onClick: () => removed && store.put(collection, removed) });
  });
}

export function openFoodEdit(log) {
  const ctx = { date: log.date, mealId: log.mealId, query: '', added: 0 };
  return openSheet({
    title: '編輯',
    render(body, sh) {
      if (log.per100) amountScreen(body, sh, ctx, { name: log.name, per100: log.per100, grams: log.grams || 100 }, log);
      else if (log.base) amountScreen(body, sh, ctx, { name: log.name, base: log.base, servings: log.servings || 1, baseGrams: log.servings ? log.grams / log.servings : null }, log);
      else manualScreen(body, sh, ctx, log, log);
    },
  });
}

// ---------- 運動 ----------
export function openExerciseSheet({ date, edit }) {
  const ctx = { date: edit?.date || date };
  return openSheet({
    title: edit ? '編輯運動' : '新增運動',
    render(body, sh) {
      if (edit) exerciseForm(body, sh, ctx, exerciseType(edit.typeId) || { id: edit.typeId, name: edit.name, met: null }, edit);
      else exercisePicker(body, sh, ctx);
    },
  });
}

function exercisePicker(body, sh, ctx) {
  sh.setHeader({ title: '選擇運動', left: { label: '取消', onClick: () => sh.close() } });
  const recentIds = [];
  for (const e of [...state.exerciseLogs].reverse()) {
    if (!recentIds.includes(e.typeId) && exerciseType(e.typeId)) recentIds.push(e.typeId);
    if (recentIds.length >= 4) break;
  }
  const groups = [...(recentIds.length ? [{ name: '最近', items: recentIds.map(exerciseType) }] : []), ...EXERCISE_GROUPS];
  setHTML(
    body,
    html`${groups.map(
      (g) => html`<div class="sec-h">${g.name}</div><div class="list">
        ${g.items.map((it) => html`<button type="button" class="row" data-type="${it.id}"><span class="grow">${it.name}</span>${icon('chevronRight', 'chev')}</button>`)}
      </div>`,
    )}`,
  );
  body.onclick = (e) => {
    const id = e.target.closest('[data-type]')?.dataset.type;
    if (id) sh.render((b) => exerciseForm(b, sh, ctx, exerciseType(id)));
  };
}

function exerciseForm(body, sh, ctx, type, editing) {
  const kg = weightFor(state, ctx.date);
  const isOther = !type.met;
  let edited = editing ? !!editing.kcalEdited : false;

  const save = async () => {
    const minutes = readNum(body, 'minutes');
    const kcal = readNum(body, 'kcal');
    const name = isOther ? body.querySelector('[name=name]').value.trim() : type.name;
    const r = V.checkExercise({ minutes, kcal });
    if (isOther && !name) r.errors.name = '請輸入運動名稱';
    showErrors(body, r.errors, ['name', 'minutes', 'kcal']);
    if (!r.ok()) return;
    if (!(await confirmWarnings(r.warnings))) return;
    const rec = {
      id: editing?.id || uid(),
      date: body.querySelector('[name=date]').value || ctx.date,
      typeId: type.id,
      name,
      minutes,
      kcal: Math.round(kcal),
      kcalEdited: isOther || edited,
      note: body.querySelector('[name=note]').value.trim(),
      createdAt: editing?.createdAt || new Date().toISOString(),
    };
    store.put('exerciseLogs', rec);
    toast(editing ? '已儲存' : `已記錄：${name}`);
    sh.close();
  };

  sh.setHeader({
    title: editing ? '編輯運動' : '運動',
    left: editing ? { label: '取消', onClick: () => sh.close() } : { label: '‹ 返回', onClick: () => sh.render((b) => exercisePicker(b, sh, ctx)) },
    right: { label: '儲存', strong: true, onClick: save },
  });

  setHTML(
    body,
    html`<div class="form">
        ${isOther
          ? html`<div class="field"><input class="wide" name="name" type="text" placeholder="運動名稱" value="${editing?.name || ''}" aria-label="運動名稱" autocomplete="off"></div>`
          : html`<div class="field"><span class="label">運動</span><span class="value">${type.name}</span></div>`}
        ${dateField(ctx.date)}
        <div class="field"><label for="f-min">時間</label><input id="f-min" name="minutes" type="text" inputmode="decimal" value="${editing ? editing.minutes : ''}" placeholder="0" autocomplete="off" ${isOther ? '' : 'data-autofocus'}><span class="unit">分鐘</span></div>
        <div class="field"><label for="f-kcal">消耗熱量</label><input id="f-kcal" name="kcal" type="text" inputmode="decimal" value="${editing ? editing.kcal : ''}" placeholder="${isOther ? '0' : '自動估算'}" autocomplete="off"><span class="unit">大卡</span></div>
        <div class="field"><input class="wide" name="note" type="text" placeholder="備註（選填），例如：胸＋三頭" value="${editing?.note || ''}" aria-label="備註" autocomplete="off"></div>
      </div>
      <p class="field-note" data-est></p>
      <p class="field-note">會扣掉這段時間本來就會消耗的基礎代謝，再加進當天的每日消耗與熱量目標。</p>
      ${editing ? html`<div class="sec-h"></div><div class="list"><button type="button" class="row danger" data-delete>刪除這筆紀錄</button></div>` : ''}
      <div class="actions"><button type="button" class="btn-primary" data-save>儲存</button></div>`,
  );

  const minInput = body.querySelector('[name=minutes]');
  const kcalInput = body.querySelector('[name=kcal]');
  const est = body.querySelector('[data-est]');
  const update = () => {
    if (isOther) {
      est.textContent = '請自己填消耗熱量（例如手錶上的數字）。';
      return;
    }
    const m = parseNum(minInput.value);
    const v = estimateKcal(type.met, kg, m);
    if (!edited) kcalInput.value = v ?? '';
    est.innerHTML = '';
    est.append(kg ? `依體重 ${fmt(kg, 1)} kg 估算${v != null ? `約 ${fmt(v)} 大卡` : ''}。` : '還沒有體重紀錄，無法自動估算，請自己填。');
    if (edited && v != null) {
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'link';
      reset.style.padding = '0';
      reset.textContent = '改回估算值';
      reset.onclick = () => {
        edited = false;
        update();
      };
      est.append(' ', reset);
    }
  };
  minInput.addEventListener('input', update);
  kcalInput.addEventListener('input', () => {
    edited = kcalInput.value.trim() !== '';
    if (!edited) update();
  });
  body.querySelector('[data-save]').addEventListener('click', save);
  if (editing) bindDelete(body, sh, editing, 'exerciseLogs');
  update();
}

// ---------- 體重 ----------
export function openWeightSheet({ date }) {
  return openSheet({
    title: '體重',
    render(body, sh) {
      let current = date;
      const draw = () => {
        const existing = state.weights.find((w) => w.date === current);
        const prev = [...state.weights].reverse().find((w) => w.date < current);
        const save = async () => {
          const d = body.querySelector('[name=date]').value || current;
          const kg = readNum(body, 'kg');
          const prevForD = [...state.weights].reverse().find((w) => w.date < d);
          const r = V.checkWeight(kg, prevForD?.kg);
          showErrors(body, r.errors, ['kg']);
          if (!r.ok()) return;
          if (!(await confirmWarnings(r.warnings))) return;
          store.put('weights', { date: d, kg: Math.round(kg * 100) / 100, updatedAt: new Date().toISOString() });
          toast(`已記錄體重 ${fmt(kg, 1)} kg`);
          sh.close();
        };
        sh.setHeader({ title: '體重', left: { label: '取消', onClick: () => sh.close() }, right: { label: '儲存', strong: true, onClick: save } });
        setHTML(
          body,
          html`<div class="form">
              ${dateField(current)}
              <div class="field"><label for="f-kg">體重</label><input id="f-kg" name="kg" type="text" inputmode="decimal" value="${existing ? existing.kg : ''}" placeholder="${prev ? prev.kg : '0.0'}" autocomplete="off" data-autofocus><span class="unit">kg</span></div>
            </div>
            <p class="field-note">${existing ? '這天已經有紀錄，儲存會覆蓋。' : prev ? `上一次：${formatDateLong(prev.date)} ${fmt(prev.kg, 1)} kg` : '建議每天早上起床、上完廁所後量。'}</p>
            ${existing ? html`<div class="sec-h"></div><div class="list"><button type="button" class="row danger" data-delete>刪除這天的體重</button></div>` : ''}
            <div class="actions"><button type="button" class="btn-primary" data-save>儲存</button></div>`,
        );
        body.querySelector('[name=date]').addEventListener('change', (e) => {
          if (e.target.value) {
            current = e.target.value;
            draw();
          }
        });
        body.querySelector('[name=kg]').addEventListener('keydown', (e) => e.key === 'Enter' && save());
        body.querySelector('[data-save]').addEventListener('click', save);
        body.querySelector('[data-delete]')?.addEventListener('click', () => {
          const removed = store.remove('weights', current);
          sh.close();
          toast('已刪除', { label: '復原', onClick: () => removed && store.put('weights', removed) });
        });
      };
      draw();
    },
  });
}

// ---------- 體脂／肌肉量 ----------
export function openBodyCompSheet({ date }) {
  return openSheet({
    title: '體脂／肌肉量',
    render(body, sh) {
      let current = date;
      const draw = () => {
        const existing = state.bodyComps.find((b) => b.date === current);
        const save = async () => {
          const d = body.querySelector('[name=date]').value || current;
          const rec = { bodyFatPct: readNum(body, 'bodyFatPct'), muscleKg: readNum(body, 'muscleKg') };
          const r = V.checkBodyComp(rec, weightFor(state, d));
          showErrors(body, r.errors, ['bodyFatPct', 'muscleKg']);
          if (!r.ok()) return;
          if (!(await confirmWarnings(r.warnings))) return;
          store.put('bodyComps', { date: d, ...rec, updatedAt: new Date().toISOString() });
          toast('已記錄');
          sh.close();
        };
        sh.setHeader({ title: '體脂／肌肉量', left: { label: '取消', onClick: () => sh.close() }, right: { label: '儲存', strong: true, onClick: save } });
        const v = (x) => (x == null ? '' : x);
        setHTML(
          body,
          html`<div class="form">
              ${dateField(current)}
              <div class="field"><label for="f-bf">體脂率</label><input id="f-bf" name="bodyFatPct" type="text" inputmode="decimal" value="${v(existing?.bodyFatPct)}" placeholder="—" autocomplete="off" data-autofocus><span class="unit">%</span></div>
              <div class="field"><label for="f-mm">肌肉量</label><input id="f-mm" name="muscleKg" type="text" inputmode="decimal" value="${v(existing?.muscleKg)}" placeholder="—" autocomplete="off"><span class="unit">kg</span></div>
            </div>
            <p class="field-note">${existing ? '這天已經有紀錄，儲存會覆蓋。' : '可以只填其中一項。有體脂率時，基礎代謝會改用較準的瘦體重公式。'}</p>
            ${existing ? html`<div class="sec-h"></div><div class="list"><button type="button" class="row danger" data-delete>刪除這筆紀錄</button></div>` : ''}
            <div class="actions"><button type="button" class="btn-primary" data-save>儲存</button></div>`,
        );
        body.querySelector('[name=date]').addEventListener('change', (e) => {
          if (e.target.value) {
            current = e.target.value;
            draw();
          }
        });
        body.querySelector('[data-save]').addEventListener('click', save);
        body.querySelector('[data-delete]')?.addEventListener('click', () => {
          const removed = store.remove('bodyComps', current);
          sh.close();
          toast('已刪除', { label: '復原', onClick: () => removed && store.put('bodyComps', removed) });
        });
      };
      draw();
    },
  });
}
