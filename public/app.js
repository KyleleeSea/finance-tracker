/* Finance Tracker frontend — vanilla JS single-page app. */

// ===================== helpers =====================

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function uid() {
  return (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2, 10));
}

const money0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const money2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function fmt$(n, cents) {
  if (!isFinite(n)) n = 0;
  const f = cents || Math.abs(n % 1) > 0.004 ? money2 : money0;
  return f.format(n);
}

function fmtPct(n) {
  return (Math.round(n * 10) / 10) + '%';
}

function num(v) {
  const n = parseFloat(v);
  return isFinite(n) ? n : 0;
}

// Month keys are 'YYYY-MM' in local time.
function monthKey(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function addMonths(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return monthKey(d);
}

const MONTHS_LONG = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function monthLabel(key, short) {
  const [y, m] = key.split('-').map(Number);
  return (short ? MONTHS_SHORT : MONTHS_LONG)[m - 1] + ' ' + y;
}

function daysInMonth(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

function todayISO() {
  const d = new Date();
  return monthKey(d) + '-' + String(d.getDate()).padStart(2, '0');
}

const PALETTE = ['#4f63f5', '#1fa860', '#f59e0b', '#e0457b', '#0ea5c6', '#8b5cf6', '#e0562b', '#2d9d78',
  '#c026d3', '#647acb', '#ca8a04', '#dc2626', '#059669', '#7c3aed', '#db2777', '#65a30d'];
const OTHER_COLOR = '#9aa1b2';

// ===================== api & state =====================

let state = null;
let saveTimer = null;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (res.status === 401 && path !== '/api/login' && path !== '/api/status') {
    showAuth('login');
    throw new Error('unauthorized');
  }
  return res;
}

function setSaveStatus(text) {
  const el = $('#save-status');
  if (el) el.textContent = text;
}

function save() {
  setSaveStatus('Saving…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const res = await api('/api/data', { method: 'PUT', body: JSON.stringify(state) });
      setSaveStatus(res.ok ? 'Saved' : 'Save failed');
    } catch (e) {
      setSaveStatus('Offline');
    }
  }, 500);
}

// mutate state, persist, optionally re-render
function commit(rerender = true) {
  save();
  if (rerender) render();
}

// ===================== budget math =====================

// Returns derived numbers for a budget: take-home pay, per-category
// annual/monthly amounts and % of take-home, allocation totals.
function budgetMath(b) {
  const gross = num(b.income);
  const deductions = (b.deductions || []).map(d => ({
    ...d,
    amount: d.mode === '%' ? gross * num(d.value) / 100 : num(d.value),
  }));
  const dedTotal = deductions.reduce((s, d) => s + d.amount, 0);
  const spendable = gross - dedTotal;
  const cats = (b.categories || []).map((c, i) => {
    let annual;
    if (c.mode === '%') annual = spendable * num(c.value) / 100;
    else annual = c.freq === 'monthly' ? num(c.value) * 12 : num(c.value);
    return {
      ...c,
      color: PALETTE[i % PALETTE.length],
      annual,
      monthly: annual / 12,
      pct: spendable > 0 ? (annual / spendable) * 100 : 0,
    };
  });
  const allocated = cats.reduce((s, c) => s + c.annual, 0);
  return { gross, deductions, dedTotal, spendable, cats, allocated, leftover: spendable - allocated };
}

function getBudget(id) {
  return state.budgets.find(b => b.id === id) || null;
}

// ===================== months / transactions =====================

function getMonth(key) {
  if (!state.months[key]) {
    // inherit budget choice from the most recent earlier month, else first budget
    let budgetId = state.budgets[0] ? state.budgets[0].id : null;
    const prior = Object.keys(state.months).filter(k => k < key).sort().pop();
    if (prior && state.months[prior].budgetId && getBudget(state.months[prior].budgetId)) {
      budgetId = state.months[prior].budgetId;
    }
    state.months[key] = { budgetId, bills: {}, subs: {}, txns: [] };
  }
  return state.months[key];
}

function billState(m, billId) {
  return m.bills[billId] || { enabled: true, paid: false, amount: null };
}

function subEnabled(m, sub) {
  return m.subs[sub.id] !== undefined ? m.subs[sub.id] : sub.active !== false;
}

// Virtual transactions from subscriptions enabled this month.
function subTxns(key) {
  const m = state.months[key];
  if (!m) return [];
  return state.subscriptions
    .filter(s => subEnabled(m, s))
    .map(s => ({
      id: 'sub:' + s.id,
      isSub: true,
      amount: num(s.amount),
      name: s.name,
      category: s.category || '',
      date: key + '-01',
    }));
}

function allTxns(key) {
  const m = state.months[key];
  if (!m) return [];
  return [...subTxns(key), ...m.txns];
}

// Spending grouped by category name (case-insensitive match).
function spendingByCat(txns) {
  const map = {};
  let total = 0;
  for (const t of txns) {
    const k = (t.category || 'Other').trim().toLowerCase();
    map[k] = (map[k] || 0) + num(t.amount);
    total += num(t.amount);
  }
  return { map, total };
}

function yearTxns(year) {
  const out = [];
  for (const key of Object.keys(state.months)) {
    if (key.startsWith(year + '-')) out.push(...allTxns(key));
  }
  return out;
}

// ===================== donut chart =====================

// slices: [{label, value, color}], returns SVG string (donut with center text)
function donutSVG(slices, size, centerTitle, centerSub) {
  const total = slices.reduce((s, x) => s + Math.max(0, x.value), 0);
  const r = size / 2 - 6;
  const cx = size / 2, cy = size / 2;
  const stroke = size >= 200 ? 30 : Math.max(10, size / 7);
  const rr = r - stroke / 2;
  const circ = 2 * Math.PI * rr;
  let offset = 0;
  let parts = '';
  if (total <= 0) {
    parts = `<circle cx="${cx}" cy="${cy}" r="${rr}" fill="none" stroke="var(--line)" stroke-width="${stroke}"/>`;
  } else {
    for (const s of slices) {
      const v = Math.max(0, s.value);
      if (v <= 0) continue;
      const len = (v / total) * circ;
      parts += `<circle cx="${cx}" cy="${cy}" r="${rr}" fill="none" stroke="${s.color}"
        stroke-width="${stroke}" stroke-dasharray="${len} ${circ - len}"
        stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})">
        <title>${esc(s.label)}: ${esc(fmt$(s.value))}</title></circle>`;
      offset += len;
    }
  }
  let center = '';
  if (centerTitle) {
    center = `<text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="${size >= 200 ? 21 : 13}"
      font-weight="700" fill="var(--text)">${esc(centerTitle)}</text>
      <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="${size >= 200 ? 12 : 9}"
      fill="var(--muted)">${esc(centerSub || '')}</text>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img">${parts}${center}</svg>`;
}

// ===================== router =====================

const CUR_KEY = () => monthKey();

function route() {
  const hash = location.hash || '#/track';
  const parts = hash.slice(2).split('/');
  return { page: parts[0] || 'track', arg: parts[1] || null };
}

function goto(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

window.addEventListener('hashchange', () => render());

function render() {
  if (!state) return;
  const { page, arg } = route();
  const view = $('#view');
  $$('#main-nav a').forEach(a => a.classList.toggle('active', a.dataset.nav === page || (page === 'archive' && a.dataset.nav === 'track')));
  window.scrollTo(0, 0);
  if (page === 'track') renderTrack(view, arg || CUR_KEY());
  else if (page === 'archive') renderArchive(view);
  else if (page === 'budgets' && arg) renderBudgetEdit(view, arg);
  else if (page === 'budgets') renderBudgets(view);
  else if (page === 'bills') renderBills(view);
  else renderTrack(view, CUR_KEY());
}

// ===================== track view =====================

function renderTrack(view, key) {
  if (!/^\d{4}-\d{2}$/.test(key)) key = CUR_KEY();
  const cur = CUR_KEY();
  const m = getMonth(key);
  if (!getBudget(m.budgetId) && state.budgets.length) {
    m.budgetId = state.budgets[0].id;
    save();
  }
  const budget = getBudget(m.budgetId);
  const math = budget ? budgetMath(budget) : null;
  const year = key.split('-')[0];

  const txns = allTxns(key);
  const { map: catSpend, total: totalSpent } = spendingByCat(txns);
  const { map: yearSpend } = spendingByCat(yearTxns(year));

  // --- month tabs
  const tabKeys = [addMonths(cur, -1), cur, addMonths(cur, 1)];
  const tabNames = ['Last month', 'This month', 'Next month'];
  const isArchived = !tabKeys.includes(key);
  const tabs = tabKeys.map((k, i) => `
    <button class="${k === key ? 'active' : ''}" data-month="${k}">
      ${monthLabel(k, true)}<span class="tab-hint">${tabNames[i]}</span>
    </button>`).join('') +
    (isArchived ? `<button class="active">${monthLabel(key, true)}<span class="tab-hint">Archived</span></button>` : '') +
    `<button data-archive="1">🗂️<span class="tab-hint">Archive</span></button>`;

  // --- bills
  const enabledBills = state.bills.filter(b => billState(m, b.id).enabled);
  const disabledBills = state.bills.filter(b => !billState(m, b.id).enabled);
  const paidCount = enabledBills.filter(b => billState(m, b.id).paid).length;
  const todayDay = new Date().getDate();

  const billRow = (b) => {
    const bs = billState(m, b.id);
    const isVar = b.amount === 'var';
    const amt = isVar ? bs.amount : b.amount;
    const overdue = key === cur && !bs.paid && bs.enabled && num(b.dueDay) < todayDay;
    return `
    <div class="bill-row ${bs.paid ? 'paid' : ''} ${bs.enabled ? '' : 'disabled'}">
      ${bs.enabled ? `<input type="checkbox" class="bill-check" data-bill="${b.id}" ${bs.paid ? 'checked' : ''} title="Paid?">` : ''}
      <div class="bill-main" data-billmain="${b.id}">
        <div class="bill-name">${esc(b.name)}</div>
        <div class="bill-meta">${b.dueDay ? `Due ${monthLabel(key, true).split(' ')[0]} ${esc(b.dueDay)}` : 'No due date'}
          ${overdue ? '<span class="overdue"> · overdue</span>' : ''}</div>
      </div>
      ${isVar && bs.enabled
        ? `<input type="number" step="0.01" min="0" inputmode="decimal" class="bill-var-input" placeholder="$ amt"
             data-billamt="${b.id}" value="${bs.amount != null ? esc(bs.amount) : ''}">`
        : `<span class="bill-amount">${isVar ? '—' : fmt$(num(b.amount))}</span>`}
      <button class="icon-btn" data-billtoggle="${b.id}" title="${bs.enabled ? 'Disable for this month' : 'Enable for this month'}">
        ${bs.enabled ? '✕' : '↩︎'}</button>
    </div>`;
  };

  const billsCard = `
  <div class="card">
    <div class="card-header"><h3>🧾 Bills</h3>
      <span class="sub">${enabledBills.length ? `${paidCount} of ${enabledBills.length} paid` : ''}</span></div>
    ${enabledBills.length ? `<div class="bills-progress"><div style="width:${enabledBills.length ? (paidCount / enabledBills.length) * 100 : 0}%"></div></div>` : ''}
    ${enabledBills.map(billRow).join('') || '<div class="empty-note">No bills yet. <a class="link-btn" href="#/bills">Add bills →</a></div>'}
    ${disabledBills.length ? `
      <button class="disabled-bills-toggle" data-showdisabled>${showDisabledBills ? '▾' : '▸'} ${disabledBills.length} disabled this month</button>
      <div class="disabled-bills ${showDisabledBills ? '' : 'hidden'}">${disabledBills.map(billRow).join('')}</div>` : ''}
  </div>`;

  // --- subscriptions
  const subsCard = state.subscriptions.length ? `
  <div class="card">
    <div class="card-header"><h3>🔁 Subscriptions</h3>
      <span class="sub">included in spending</span></div>
    ${state.subscriptions.map(s => `
      <div class="sub-row">
        <div class="sub-main">
          <div class="sub-name">${esc(s.name)}</div>
          <div class="sub-meta">${fmt$(num(s.amount))}/mo${s.category ? ' · ' + esc(s.category) : ''}</div>
        </div>
        <label class="switch"><input type="checkbox" data-subtoggle="${s.id}" ${subEnabled(m, s) ? 'checked' : ''}><span class="slider"></span></label>
      </div>`).join('')}
  </div>` : '';

  // --- budget picker
  const budgetCard = `
  <div class="card">
    <div class="card-header"><h3>📊 Budget</h3>
      ${budget ? `<a class="link-btn" href="#/budgets/${budget.id}">edit</a>` : ''}</div>
    ${state.budgets.length ? `
      <select id="month-budget">
        ${state.budgets.map(b => `<option value="${b.id}" ${b.id === m.budgetId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
      </select>` : `<div class="empty-note">No budgets yet. <a class="link-btn" href="#/budgets">Create one →</a></div>`}
  </div>`;

  // --- add transaction form
  const catOptions = math
    ? math.cats.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('') + '<option value="Other">Other</option>'
    : '<option value="Other">Other</option>';
  const defaultDate = key === cur ? todayISO() : key + '-01';

  const addCard = `
  <div class="card">
    <div class="card-header"><h3>➕ Add transaction</h3></div>
    <form class="txn-form" id="txn-form">
      <input type="number" id="txn-amount" step="0.01" min="0" inputmode="decimal" placeholder="$ 0.00" required>
      <input type="text" id="txn-name" placeholder="Name (optional)" autocomplete="off">
      <div class="txn-form-row2">
        <select id="txn-cat">${catOptions}</select>
        <input type="date" id="txn-date" value="${defaultDate}" min="${key}-01" max="${key}-${String(daysInMonth(key)).padStart(2, '0')}">
      </div>
      <div class="txn-form-actions">
        <button type="submit" class="btn btn-primary" id="txn-submit">Add</button>
        <button type="button" class="btn hidden" id="txn-cancel">Cancel</button>
      </div>
      <input type="hidden" id="txn-editing" value="">
    </form>
  </div>`;

  // --- spending by category
  let catRows = '';
  const matched = new Set();
  if (math) {
    catRows = math.cats.map(c => {
      const lk = c.name.trim().toLowerCase();
      matched.add(lk);
      const mSpent = catSpend[lk] || 0;
      const ySpent = yearSpend[lk] || 0;
      const isMonthly = c.freq === 'monthly';
      const budgetAmt = isMonthly ? c.monthly : c.annual;
      const spent = isMonthly ? mSpent : ySpent;
      const pct = budgetAmt > 0 ? (spent / budgetAmt) * 100 : (spent > 0 ? 101 : 0);
      return `
      <div class="cat-row">
        <div class="cat-top">
          <span class="cat-dot" style="background:${c.color}"></span>
          <span class="cat-name">${esc(c.name)}<span class="freq-tag">${isMonthly ? 'mo' : 'yr'}</span></span>
          <span class="cat-nums"><b>${fmt$(spent)}</b> / ${fmt$(budgetAmt)}</span>
        </div>
        <div class="cat-bar"><div class="${pct > 100 ? 'over' : ''}" style="width:${Math.min(100, pct)}%;background:${c.color}"></div></div>
        <div class="cat-sub">${isMonthly
          ? `${fmt$(Math.max(0, budgetAmt - mSpent))} left this month · ${fmt$(ySpent)} in ${year}`
          : `${fmt$(Math.max(0, budgetAmt - ySpent))} left in ${year} · ${fmt$(mSpent)} this month`}</div>
      </div>`;
    }).join('');
  }
  // spending in categories not present in the budget
  const otherKeys = Object.keys(catSpend).filter(k => !matched.has(k));
  for (const k of otherKeys) {
    const label = txns.find(t => (t.category || 'Other').trim().toLowerCase() === k);
    catRows += `
      <div class="cat-row">
        <div class="cat-top">
          <span class="cat-dot" style="background:${OTHER_COLOR}"></span>
          <span class="cat-name">${esc(label && label.category ? label.category : 'Other')}</span>
          <span class="cat-nums"><b>${fmt$(catSpend[k])}</b> this month</span>
        </div>
      </div>`;
  }

  const spendCard = `
  <div class="card">
    <div class="card-header"><h3>📈 Spending by category</h3>
      <span class="sub">${monthLabel(key, true)} & ${year}</span></div>
    ${catRows || '<div class="empty-note">Pick a budget to see category tracking.</div>'}
  </div>`;

  // --- transactions list
  const sorted = [...txns].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.created || 0) - (a.created || 0));
  const budgetCatColor = (name) => {
    if (!math) return OTHER_COLOR;
    const c = math.cats.find(c => c.name.trim().toLowerCase() === (name || '').trim().toLowerCase());
    return c ? c.color : OTHER_COLOR;
  };
  const txnRows = sorted.map(t => {
    const day = t.date ? t.date.split('-')[2] : '–';
    return `
    <div class="txn-row">
      <div class="txn-date"><b>${esc(day.replace(/^0/, ''))}</b>${monthLabel(key, true).split(' ')[0]}</div>
      <div class="txn-main">
        <div class="txn-name">${esc(t.name || t.category || 'Transaction')}</div>
        <span class="txn-chip" style="background:${budgetCatColor(t.category)}">${esc(t.category || 'Other')}</span>
        ${t.isSub ? '<span class="txn-chip sub-chip">subscription</span>' : ''}
      </div>
      <span class="txn-amt">${fmt$(num(t.amount))}</span>
      <div class="txn-actions">
        ${t.isSub ? '' : `<button class="icon-btn" data-edittxn="${t.id}" title="Edit">✎</button>
        <button class="icon-btn" data-deltxn="${t.id}" title="Delete">🗑</button>`}
      </div>
    </div>`;
  }).join('');

  const txnCard = `
  <div class="card">
    <div class="card-header"><h3>🧮 Transactions</h3><span class="sub">${sorted.length || 'none'}</span></div>
    ${txnRows || '<div class="empty-note">No transactions yet — add one above.</div>'}
  </div>`;

  // --- summary strip
  const monthBudgetTotal = math ? math.spendable / 12 : 0;
  const remaining = monthBudgetTotal - totalSpent;
  const summary = `
  <div class="summary-strip">
    <div class="summary-tile"><div class="label">Spent in ${monthLabel(key, true)}</div>
      <div class="value">${fmt$(totalSpent)}</div></div>
    <div class="summary-tile"><div class="label">${math ? 'Left of ' + fmt$(monthBudgetTotal) + '/mo' : 'Monthly budget'}</div>
      <div class="value ${math ? (remaining >= 0 ? 'good' : 'bad') : ''}">${math ? fmt$(remaining) : '—'}</div></div>
    <div class="summary-tile"><div class="label">Bills paid</div>
      <div class="value">${enabledBills.length ? `${paidCount}/${enabledBills.length}` : '—'}</div></div>
  </div>`;

  view.innerHTML = `
    <div class="month-tabs">${tabs}</div>
    ${summary}
    <div class="track-grid">
      <div>
        ${billsCard}
        ${subsCard}
        ${budgetCard}
      </div>
      <div>
        ${addCard}
        ${spendCard}
        ${txnCard}
      </div>
    </div>`;

  wireTrack(view, key, m);
}

let showDisabledBills = false;

function wireTrack(view, key, m) {
  // month tabs
  $$('[data-month]', view).forEach(btn => btn.onclick = () => goto('#/track/' + btn.dataset.month));
  const arch = $('[data-archive]', view);
  if (arch) arch.onclick = () => goto('#/archive');

  // bill paid checkboxes
  $$('[data-bill]', view).forEach(cb => cb.onchange = () => {
    m.bills[cb.dataset.bill] = { ...billState(m, cb.dataset.bill), paid: cb.checked };
    commit();
  });
  // bill enable/disable
  $$('[data-billtoggle]', view).forEach(btn => btn.onclick = () => {
    const bs = billState(m, btn.dataset.billtoggle);
    m.bills[btn.dataset.billtoggle] = { ...bs, enabled: !bs.enabled };
    commit();
  });
  // variable bill amounts
  $$('[data-billamt]', view).forEach(inp => inp.onchange = () => {
    const id = inp.dataset.billamt;
    m.bills[id] = { ...billState(m, id), amount: inp.value === '' ? null : num(inp.value) };
    commit(false);
  });
  const showBtn = $('[data-showdisabled]', view);
  if (showBtn) showBtn.onclick = () => { showDisabledBills = !showDisabledBills; render(); };

  // subscriptions
  $$('[data-subtoggle]', view).forEach(cb => cb.onchange = () => {
    m.subs[cb.dataset.subtoggle] = cb.checked;
    commit();
  });

  // budget picker
  const sel = $('#month-budget', view);
  if (sel) sel.onchange = () => { m.budgetId = sel.value; commit(); };

  // add / edit transaction
  const form = $('#txn-form', view);
  if (form) {
    form.onsubmit = (e) => {
      e.preventDefault();
      const amount = num($('#txn-amount').value);
      if (!(amount > 0)) return;
      const editingId = $('#txn-editing').value;
      const txn = {
        amount,
        name: $('#txn-name').value.trim(),
        category: $('#txn-cat').value,
        date: $('#txn-date').value || key + '-01',
      };
      if (editingId) {
        const existing = m.txns.find(t => t.id === editingId);
        if (existing) Object.assign(existing, txn);
      } else {
        m.txns.push({ id: uid(), created: Date.now(), ...txn });
      }
      commit();
      const amtEl = $('#txn-amount');
      if (amtEl) amtEl.focus();
    };
    $('#txn-cancel').onclick = () => render();
    $$('[data-edittxn]', view).forEach(btn => btn.onclick = () => {
      const t = m.txns.find(t => t.id === btn.dataset.edittxn);
      if (!t) return;
      $('#txn-amount').value = t.amount;
      $('#txn-name').value = t.name || '';
      $('#txn-cat').value = t.category || 'Other';
      $('#txn-date').value = t.date || key + '-01';
      $('#txn-editing').value = t.id;
      $('#txn-submit').textContent = 'Save';
      $('#txn-cancel').classList.remove('hidden');
      $('#txn-amount').focus();
      window.scrollTo({ top: $('#txn-form').getBoundingClientRect().top + window.scrollY - 120, behavior: 'smooth' });
    });
    $$('[data-deltxn]', view).forEach(btn => btn.onclick = () => {
      m.txns = m.txns.filter(t => t.id !== btn.dataset.deltxn);
      commit();
    });
  }
}

// ===================== archive view =====================

function renderArchive(view) {
  const cur = CUR_KEY();
  const recent = [addMonths(cur, -1), cur, addMonths(cur, 1)];
  const keys = Object.keys(state.months)
    .filter(k => !recent.includes(k))
    .filter(k => {
      const m = state.months[k];
      return m.txns.length || Object.keys(m.bills).length || Object.keys(m.subs).length;
    })
    .sort().reverse();

  const rows = keys.map(k => {
    const { total } = spendingByCat(allTxns(k));
    const m = state.months[k];
    const enabled = state.bills.filter(b => billState(m, b.id).enabled);
    const paid = enabled.filter(b => billState(m, b.id).paid).length;
    return `
    <div class="archive-row" data-open="${k}">
      <span class="a-name">${monthLabel(k)}</span>
      <span class="a-meta">${fmt$(total)} spent${enabled.length ? ` · ${paid}/${enabled.length} bills paid` : ''}</span>
    </div>`;
  }).join('');

  view.innerHTML = `
    <div class="page-header">
      <h2>🗂️ Archive</h2>
      <button class="btn btn-sm" data-back>← Back to this month</button>
    </div>
    <div class="card">
      <div class="field-row">
        <label for="jump-month">Jump to any month:</label>
        <input type="month" id="jump-month" style="max-width:180px">
        <button class="btn btn-sm btn-primary" id="jump-go">Open</button>
      </div>
    </div>
    <div class="card">
      ${rows || '<div class="empty-note">No archived months yet. Months outside the last/current/next window appear here once they have data.</div>'}
    </div>`;

  $('[data-back]', view).onclick = () => goto('#/track');
  $$('[data-open]', view).forEach(r => r.onclick = () => goto('#/track/' + r.dataset.open));
  $('#jump-go', view).onclick = () => {
    const v = $('#jump-month').value;
    if (v) goto('#/track/' + v);
  };
}

// ===================== budgets list =====================

function renderBudgets(view) {
  const cards = state.budgets.map(b => {
    const math = budgetMath(b);
    const slices = math.cats.map(c => ({ label: c.name, value: c.annual, color: c.color }));
    if (math.leftover > 0) slices.push({ label: 'Unallocated', value: math.leftover, color: '#e4e8f0' });
    return `
    <div class="card budget-card" data-open="${b.id}">
      <div class="mini-donut">${donutSVG(slices, 72)}</div>
      <div class="b-info">
        <div class="b-name">${esc(b.name)}</div>
        <div class="b-meta">${fmt$(math.spendable)} take-home / yr · ${b.categories.length} categories
          ${math.leftover < -0.005 ? ' · <span style="color:var(--red)">over-allocated</span>' : ''}</div>
      </div>
      <button class="icon-btn" data-dup="${b.id}" title="Duplicate">⧉</button>
      <button class="icon-btn" data-del="${b.id}" title="Delete">🗑</button>
    </div>`;
  }).join('');

  view.innerHTML = `
    <div class="page-header">
      <h2>📊 Budgets</h2>
      <button class="btn btn-primary" id="new-budget">＋ New budget</button>
    </div>
    ${cards || `<div class="card"><div class="empty-note">No budgets yet.<br><br>
      A budget starts with your annual income, subtracts off-the-top items like taxes and 401k,
      then splits what's left into monthly and annual spending categories.</div></div>`}`;

  $('#new-budget', view).onclick = () => {
    const b = {
      id: uid(),
      name: 'My Budget',
      income: 0,
      deductions: [{ id: uid(), name: 'Taxes', mode: '%', value: 25 }],
      categories: [
        { id: uid(), name: 'Rent', freq: 'monthly', mode: '$', value: 0 },
        { id: uid(), name: 'Groceries', freq: 'monthly', mode: '$', value: 0 },
        { id: uid(), name: 'Travel', freq: 'annual', mode: '$', value: 0 },
      ],
    };
    state.budgets.push(b);
    save();
    goto('#/budgets/' + b.id);
  };
  $$('[data-open]', view).forEach(c => c.onclick = (e) => {
    if (e.target.closest('.icon-btn')) return;
    goto('#/budgets/' + c.dataset.open);
  });
  $$('[data-dup]', view).forEach(btn => btn.onclick = () => {
    const src = getBudget(btn.dataset.dup);
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = uid();
    copy.name = src.name + ' (copy)';
    copy.deductions.forEach(d => d.id = uid());
    copy.categories.forEach(c => c.id = uid());
    state.budgets.push(copy);
    commit();
  });
  $$('[data-del]', view).forEach(btn => btn.onclick = () => {
    const b = getBudget(btn.dataset.del);
    if (!confirm(`Delete budget "${b.name}"? Months using it will need a new budget selected.`)) return;
    state.budgets = state.budgets.filter(x => x.id !== b.id);
    commit();
  });
}

// ===================== budget editor =====================

function renderBudgetEdit(view, id) {
  const b = getBudget(id);
  if (!b) { goto('#/budgets'); return; }

  const dedRows = b.deductions.map(d => `
    <div class="ded-row" data-ded="${d.id}">
      <input type="text" data-field="name" value="${esc(d.name)}" placeholder="e.g. Taxes, 401k">
      <input type="number" step="any" min="0" inputmode="decimal" data-field="value" value="${esc(d.value)}" placeholder="0">
      <select data-field="mode"><option value="$" ${d.mode !== '%' ? 'selected' : ''}>$</option><option value="%" ${d.mode === '%' ? 'selected' : ''}>%</option></select>
      <button class="icon-btn" data-delded="${d.id}" title="Remove">🗑</button>
    </div>`).join('');

  const catRows = b.categories.map((c, i) => `
    <div class="cat-edit-row" data-cat="${c.id}">
      <span class="cat-color-dot" style="background:${PALETTE[i % PALETTE.length]}"></span>
      <input type="text" data-field="name" value="${esc(c.name)}" placeholder="Category name">
      <select data-field="freq">
        <option value="monthly" ${c.freq === 'monthly' ? 'selected' : ''}>Monthly</option>
        <option value="annual" ${c.freq !== 'monthly' ? 'selected' : ''}>Annual</option>
      </select>
      <input type="number" step="any" min="0" inputmode="decimal" data-field="value" value="${esc(c.value)}" placeholder="0">
      <select data-field="mode"><option value="$" ${c.mode !== '%' ? 'selected' : ''}>$</option><option value="%" ${c.mode === '%' ? 'selected' : ''}>%</option></select>
      <button class="icon-btn" data-delcat="${c.id}" title="Remove">🗑</button>
    </div>`).join('');

  view.innerHTML = `
    <div class="page-header">
      <button class="btn btn-ghost btn-sm" data-back>← Budgets</button>
      <span class="muted" style="font-size:13px">changes save automatically</span>
    </div>
    <div class="budget-grid">
      <div>
        <div class="card">
          <div class="card-header"><h3>Budget name</h3></div>
          <input type="text" id="b-name" value="${esc(b.name)}" placeholder="Budget name">
        </div>
        <div class="card">
          <div class="card-header"><h3>💵 Annual income</h3><span class="sub">before taxes</span></div>
          <div class="money-input"><span>$</span>
            <input type="number" step="any" min="0" inputmode="decimal" id="b-income" value="${esc(b.income || '')}" placeholder="75,000"></div>
          <div style="margin-top:16px" class="card-header"><h3>➖ Off the top</h3><span class="sub">taxes, 401k, etc.</span></div>
          <div id="ded-list">${dedRows || '<div class="empty-note">Nothing subtracted yet.</div>'}</div>
          <button class="btn btn-sm" id="add-ded">＋ Add deduction</button>
          <div class="takehome-line"><span>Take-home (spendable)</span><b id="takehome-val"></b></div>
        </div>
        <div class="card">
          <div class="card-header"><h3>🗂 Categories</h3>
            <span class="sub">$ is per month for monthly, per year for annual · % is of take-home</span></div>
          <div id="cat-list">${catRows || '<div class="empty-note">No categories yet.</div>'}</div>
          <div style="display:flex;gap:8px;margin-top:8px">
            <button class="btn btn-sm" id="add-cat-monthly">＋ Monthly category</button>
            <button class="btn btn-sm" id="add-cat-annual">＋ Annual category</button>
          </div>
        </div>
      </div>
      <div>
        <div class="card" id="chart-card"></div>
      </div>
    </div>`;

  const updateChart = () => {
    const math = budgetMath(b);
    const overPct = math.spendable > 0 ? (math.allocated / math.spendable) * 100 : (math.allocated > 0 ? Infinity : 0);
    const slices = math.cats.map(c => ({ label: c.name || 'Unnamed', value: c.annual, color: c.color }));
    if (math.leftover > 0.005) slices.push({ label: 'Unallocated', value: math.leftover, color: '#e4e8f0' });

    const legend = math.cats.map(c => `
      <div class="legend-row">
        <span class="dot" style="background:${c.color}"></span>
        <span class="l-name">${esc(c.name || 'Unnamed')}<span class="freq-tag">${c.freq === 'monthly' ? 'mo' : 'yr'}</span></span>
        <span class="l-nums"><b>${fmtPct(c.pct)}</b> · ${fmt$(c.monthly)}/mo · ${fmt$(c.annual)}/yr</span>
      </div>`).join('') +
      (math.leftover > 0.005 ? `
      <div class="legend-row">
        <span class="dot" style="background:#e4e8f0"></span>
        <span class="l-name muted">Unallocated</span>
        <span class="l-nums">${fmtPct(math.spendable > 0 ? math.leftover / math.spendable * 100 : 0)} · ${fmt$(math.leftover)}/yr</span>
      </div>` : '');

    $('#chart-card').innerHTML = `
      <div class="card-header"><h3>Budget breakdown</h3></div>
      ${math.leftover < -0.005 ? `<div class="warning-banner">⚠️ Over-allocated by ${fmt$(-math.leftover)}
        (${isFinite(overPct) ? fmtPct(overPct) : '∞'} of take-home). That's okay — just a heads-up.</div>` : ''}
      <div class="donut-wrap">
        ${donutSVG(slices, 230, fmt$(math.spendable / 12), 'take-home / month')}
        <div class="legend">${legend}</div>
      </div>
      <div class="takehome-line"><span>Gross income</span><b>${fmt$(math.gross)}/yr</b></div>
      <div class="takehome-line"><span>Off the top</span><b>−${fmt$(math.dedTotal)}/yr</b></div>
      <div class="takehome-line"><span>Take-home</span><b>${fmt$(math.spendable)}/yr · ${fmt$(math.spendable / 12)}/mo</b></div>
      <div class="takehome-line"><span>Allocated</span>
        <b style="color:${math.leftover < -0.005 ? 'var(--red)' : 'inherit'}">${fmt$(math.allocated)}/yr (${fmtPct(overPct === Infinity ? 0 : overPct)})</b></div>`;
    const th = $('#takehome-val');
    if (th) th.textContent = fmt$(math.spendable) + '/yr';
  };
  updateChart();

  // --- wiring: update state on input without full re-render (keeps focus)
  $('[data-back]', view).onclick = () => goto('#/budgets');
  $('#b-name').oninput = (e) => { b.name = e.target.value; save(); };
  $('#b-income').oninput = (e) => { b.income = num(e.target.value); save(); updateChart(); };

  const wireRow = (rowSel, list) => {
    $$(rowSel, view).forEach(row => {
      const item = list.find(x => x.id === (row.dataset.ded || row.dataset.cat));
      if (!item) return;
      $$('[data-field]', row).forEach(inp => {
        inp[inp.tagName === 'SELECT' ? 'onchange' : 'oninput'] = () => {
          item[inp.dataset.field] = inp.dataset.field === 'value' ? num(inp.value) : inp.value;
          save();
          updateChart();
        };
      });
    });
  };
  wireRow('.ded-row', b.deductions);
  wireRow('.cat-edit-row', b.categories);

  $('#add-ded').onclick = () => {
    b.deductions.push({ id: uid(), name: '', mode: '$', value: 0 });
    save(); renderBudgetEdit(view, id);
    const rows = $$('.ded-row input[data-field="name"]', view);
    if (rows.length) rows[rows.length - 1].focus();
  };
  const addCat = (freq) => {
    b.categories.push({ id: uid(), name: '', freq, mode: '$', value: 0 });
    save(); renderBudgetEdit(view, id);
    const rows = $$('.cat-edit-row input[data-field="name"]', view);
    if (rows.length) rows[rows.length - 1].focus();
  };
  $('#add-cat-monthly').onclick = () => addCat('monthly');
  $('#add-cat-annual').onclick = () => addCat('annual');
  $$('[data-delded]', view).forEach(btn => btn.onclick = () => {
    b.deductions = b.deductions.filter(d => d.id !== btn.dataset.delded);
    save(); renderBudgetEdit(view, id);
  });
  $$('[data-delcat]', view).forEach(btn => btn.onclick = () => {
    b.categories = b.categories.filter(c => c.id !== btn.dataset.delcat);
    save(); renderBudgetEdit(view, id);
  });
}

// ===================== bills & subscriptions editor =====================

function renderBills(view) {
  const billRows = state.bills.map(b => `
    <div class="edit-list-row bill-edit-row" data-bill="${b.id}">
      <input type="text" data-field="name" value="${esc(b.name)}" placeholder="Bill name">
      <input type="number" min="1" max="31" inputmode="numeric" data-field="dueDay" value="${esc(b.dueDay || '')}" placeholder="Day" title="Day of month due">
      <input type="number" step="0.01" min="0" inputmode="decimal" data-field="amount" value="${b.amount === 'var' ? '' : esc(b.amount)}"
        placeholder="$" ${b.amount === 'var' ? 'disabled' : ''}>
      <label class="var-label"><input type="checkbox" data-field="var" ${b.amount === 'var' ? 'checked' : ''}>var</label>
      <button class="icon-btn" data-delbill="${b.id}" title="Delete">🗑</button>
    </div>`).join('');

  const subRows = state.subscriptions.map(s => `
    <div class="edit-list-row sub-edit-row" data-sub="${s.id}">
      <input type="text" data-field="name" value="${esc(s.name)}" placeholder="Subscription name">
      <input type="number" step="0.01" min="0" inputmode="decimal" data-field="amount" value="${esc(s.amount)}" placeholder="$/month">
      <input type="text" data-field="category" value="${esc(s.category || '')}" placeholder="Category (optional)">
      <label class="var-label" title="Include in new months by default"><input type="checkbox" data-field="active" ${s.active !== false ? 'checked' : ''}>on</label>
      <button class="icon-btn" data-delsub="${s.id}" title="Delete">🗑</button>
    </div>`).join('');

  view.innerHTML = `
    <div class="page-header"><h2>🧾 Bills & Subscriptions</h2></div>

    <div class="card">
      <div class="card-header"><h3>Bills</h3>
        <span class="sub">show up as a monthly checklist on the Track page</span></div>
      ${state.bills.length ? `<div class="col-heads bill-edit-row"><span>Name</span><span>Due day</span><span>Amount</span><span></span><span></span></div>` : ''}
      ${billRows || '<div class="empty-note">No bills yet. Add rent, utilities, credit cards…<br>Check "var" for bills whose amount changes each month.</div>'}
      <button class="btn btn-sm" id="add-bill" style="margin-top:10px">＋ Add bill</button>
    </div>

    <div class="card">
      <div class="card-header"><h3>Subscriptions</h3>
        <span class="sub">auto-added to each month's transactions when enabled</span></div>
      ${state.subscriptions.length ? `<div class="col-heads sub-edit-row"><span>Name</span><span>$/month</span><span>Category</span><span></span><span></span></div>` : ''}
      ${subRows || '<div class="empty-note">No subscriptions yet. Add Netflix, Spotify, gym…<br>They count toward the matching budget category automatically.</div>'}
      <button class="btn btn-sm" id="add-sub" style="margin-top:10px">＋ Add subscription</button>
    </div>`;

  const wire = (rowSel, list, idAttr) => {
    $$(rowSel, view).forEach(row => {
      const item = list.find(x => x.id === row.dataset[idAttr]);
      if (!item) return;
      $$('[data-field]', row).forEach(inp => {
        const f = inp.dataset.field;
        if (f === 'var') {
          inp.onchange = () => {
            item.amount = inp.checked ? 'var' : 0;
            save(); renderBills(view);
          };
        } else if (f === 'active') {
          inp.onchange = () => { item.active = inp.checked; save(); };
        } else {
          inp[inp.tagName === 'SELECT' ? 'onchange' : 'oninput'] = () => {
            item[f] = (f === 'amount' || f === 'dueDay') ? (inp.value === '' ? '' : num(inp.value)) : inp.value;
            save();
          };
        }
      });
    });
  };
  wire('.bill-edit-row[data-bill]', state.bills, 'bill');
  wire('.sub-edit-row[data-sub]', state.subscriptions, 'sub');

  $('#add-bill', view).onclick = () => {
    state.bills.push({ id: uid(), name: '', dueDay: 1, amount: 0 });
    save(); renderBills(view);
    const rows = $$('.bill-edit-row input[data-field="name"]', view);
    if (rows.length) rows[rows.length - 1].focus();
  };
  $('#add-sub', view).onclick = () => {
    state.subscriptions.push({ id: uid(), name: '', amount: 0, category: '', active: true });
    save(); renderBills(view);
    const rows = $$('.sub-edit-row input[data-field="name"]', view);
    if (rows.length) rows[rows.length - 1].focus();
  };
  $$('[data-delbill]', view).forEach(btn => btn.onclick = () => {
    const bill = state.bills.find(b => b.id === btn.dataset.delbill);
    if (bill && bill.name && !confirm(`Delete bill "${bill.name}"?`)) return;
    state.bills = state.bills.filter(b => b.id !== btn.dataset.delbill);
    save(); renderBills(view);
  });
  $$('[data-delsub]', view).forEach(btn => btn.onclick = () => {
    const sub = state.subscriptions.find(s => s.id === btn.dataset.delsub);
    if (sub && sub.name && !confirm(`Delete subscription "${sub.name}"?`)) return;
    state.subscriptions = state.subscriptions.filter(s => s.id !== btn.dataset.delsub);
    save(); renderBills(view);
  });
}

// ===================== auth & boot =====================

function showAuth(mode) {
  $('#app').classList.add('hidden');
  $('#auth-screen').classList.remove('hidden');
  $('#setup-form').classList.toggle('hidden', mode !== 'setup');
  $('#login-form').classList.toggle('hidden', mode !== 'login');
  const focusEl = mode === 'setup' ? $('#setup-password') : $('#login-password');
  setTimeout(() => focusEl && focusEl.focus(), 50);
}

async function startApp() {
  const res = await api('/api/data');
  state = await res.json();
  // normalize shape defensively
  state.budgets = state.budgets || [];
  state.bills = state.bills || [];
  state.subscriptions = state.subscriptions || [];
  state.months = state.months || {};
  $('#auth-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  setSaveStatus('');
  render();
}

async function init() {
  const res = await api('/api/status');
  const status = await res.json();
  if (status.authed) return startApp();
  showAuth(status.needsSetup ? 'setup' : 'login');
}

$('#setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('#setup-password').value;
  if (pw !== $('#setup-confirm').value) {
    $('#setup-error').textContent = 'Passwords do not match.';
    return;
  }
  const res = await api('/api/setup', { method: 'POST', body: JSON.stringify({ password: pw }) });
  if (res.ok) startApp();
  else $('#setup-error').textContent = (await res.json()).error || 'Setup failed.';
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  const res = await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('#login-password').value }) });
  if (res.ok) {
    $('#login-password').value = '';
    startApp();
  } else {
    $('#login-error').textContent = 'Incorrect password — try again.';
  }
});

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' });
  state = null;
  showAuth('login');
});

init();
