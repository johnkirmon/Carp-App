(() => {
  'use strict';

  // --- Utilities ---
  const $ = (id) => document.getElementById(id);
  const todayISO = () => new Date().toISOString().slice(0, 10);
  const shiftDaysISO = (days) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const money = (v) => '₹' + Math.round(num(v)).toLocaleString('en-IN');

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  // --- State & Storage ---
  const EMPTY_DATA = () => ({
    carpenters: [],
    sites: [],
    attendance: [],
    wagePayments: [],
    carpenterAdvances: [],
    clientAdvances: [],
    updatedAt: null
  });

  let activePin = 'default';
  let cloudDbUrl = '';
  let state = EMPTY_DATA();
  let deferredInstallPrompt = null;

  const STORAGE_META_KEY = 'carpenter_app_meta_v1';
  const dataStorageKey = (pin) => `carpenter_app_data_${pin || 'default'}`;

  function sanitizePin(raw) {
    return String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '') || 'default';
  }

  function normalizeDbUrl(raw) {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    if (!/^https?:\/\//i.test(trimmed)) return '';
    return trimmed;
  }

  function loadMetaFromUrlAndStorage() {
    const params = new URLSearchParams(window.location.search);
    const savedMeta = JSON.parse(localStorage.getItem(STORAGE_META_KEY) || '{}');

    const urlPin = params.get('pin');
    const urlDb = params.get('db');

    activePin = sanitizePin(urlPin || savedMeta.pin || 'default');
    cloudDbUrl = normalizeDbUrl(urlDb || savedMeta.cloudDbUrl || '');

    saveMeta();
  }

  function saveMeta() {
    localStorage.setItem(
      STORAGE_META_KEY,
      JSON.stringify({ pin: activePin, cloudDbUrl })
    );
  }

  function loadLocalData() {
    try {
      const raw = localStorage.getItem(dataStorageKey(activePin));
      if (!raw) {
        state = EMPTY_DATA();
        return;
      }
      const parsed = JSON.parse(raw);
      state = {
        ...EMPTY_DATA(),
        ...parsed,
        carpenters: Array.isArray(parsed.carpenters) ? parsed.carpenters : [],
        sites: Array.isArray(parsed.sites) ? parsed.sites : [],
        attendance: Array.isArray(parsed.attendance) ? parsed.attendance : [],
        wagePayments: Array.isArray(parsed.wagePayments) ? parsed.wagePayments : [],
        carpenterAdvances: Array.isArray(parsed.carpenterAdvances) ? parsed.carpenterAdvances : [],
        clientAdvances: Array.isArray(parsed.clientAdvances) ? parsed.clientAdvances : []
      };
    } catch {
      state = EMPTY_DATA();
    }
  }

  function saveData({ sync = true } = {}) {
    state.updatedAt = new Date().toISOString();
    localStorage.setItem(dataStorageKey(activePin), JSON.stringify(state));
    if (sync && cloudDbUrl && activePin !== 'default') {
      uploadToCloud({ silent: true });
    }
  }

  // --- Cloud Sync (Google Apps Script or Firebase RTDB) ---
  const isAppsScriptUrl = (url) =>
    url.includes('script.google.com') || url.includes('script.googleusercontent.com');

  function setSyncStatus(mode, text) {
    const pill = $('headerSyncPill');
    const label = $('headerSyncText');
    const banner = $('cloudStatusBanner');
    pill.className = 'sync-pill ' + (mode || '');
    label.textContent = text;
    if (banner) {
      banner.className = 'status-banner' + (mode === 'synced' ? ' success' : mode === 'error' ? ' warning' : '');
      banner.innerHTML = `<strong>Live Status:</strong> ${esc(text)}${
        activePin !== 'default' ? ` (PIN: <code>${esc(activePin)}</code>)` : ''
      }`;
    }
  }

  function cloudEndpoint() {
    if (!cloudDbUrl || activePin === 'default') return '';
    if (isAppsScriptUrl(cloudDbUrl)) {
      const sep = cloudDbUrl.includes('?') ? '&' : '?';
      return `${cloudDbUrl}${sep}pin=${encodeURIComponent(activePin)}`;
    }
    return `${cloudDbUrl}/carpenter_rooms/${encodeURIComponent(activePin)}.json`;
  }

  async function downloadFromCloud({ silent = false } = {}) {
    const url = cloudEndpoint();
    if (!url) {
      setSyncStatus('', activePin === 'default' ? 'Local Mode (No PIN)' : 'Local Mode (No Cloud URL)');
      if (!silent) showToast('Enter a Sync PIN and Cloud Sync URL first.');
      return false;
    }
    setSyncStatus('syncing', 'Fetching data...');
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const remote = await res.json();
      if (remote && typeof remote === 'object' && !remote.error) {
        state = {
          ...EMPTY_DATA(),
          ...remote,
          carpenters: Array.isArray(remote.carpenters) ? remote.carpenters : [],
          sites: Array.isArray(remote.sites) ? remote.sites : [],
          attendance: Array.isArray(remote.attendance) ? remote.attendance : [],
          wagePayments: Array.isArray(remote.wagePayments) ? remote.wagePayments : [],
          carpenterAdvances: Array.isArray(remote.carpenterAdvances) ? remote.carpenterAdvances : [],
          clientAdvances: Array.isArray(remote.clientAdvances) ? remote.clientAdvances : []
        };
        localStorage.setItem(dataStorageKey(activePin), JSON.stringify(state));
        renderAll();
      }
      setSyncStatus('synced', 'Cloud Synced');
      if (!silent) showToast('Downloaded latest data from cloud.');
      return true;
    } catch (err) {
      setSyncStatus('error', 'Sync Error');
      if (!silent) showToast('Cloud download failed: ' + err.message);
      return false;
    }
  }

  async function uploadToCloud({ silent = false } = {}) {
    if (!cloudDbUrl || activePin === 'default') {
      if (!silent) showToast('Enter a Sync PIN and Cloud Sync URL first.');
      return false;
    }
    setSyncStatus('syncing', 'Syncing...');
    try {
      const isGas = isAppsScriptUrl(cloudDbUrl);
      const res = await fetch(isGas ? cloudDbUrl : cloudEndpoint(), {
        method: isGas ? 'POST' : 'PUT',
        headers: { 'Content-Type': isGas ? 'text/plain;charset=utf-8' : 'application/json' },
        body: JSON.stringify(isGas ? { pin: activePin, data: state } : state)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSyncStatus('synced', 'Cloud Synced');
      if (!silent) showToast('Uploaded data to cloud.');
      return true;
    } catch (err) {
      setSyncStatus('error', 'Sync Error');
      if (!silent) showToast('Cloud upload failed: ' + err.message);
      return false;
    }
  }

  // --- Navigation ---
  function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
  }

  // --- Helpers for Lookups & Calculations ---
  const findCarpenter = (id) => state.carpenters.find((c) => c.id === id);
  const findSite = (id) => state.sites.find((s) => s.id === id);

  function computeEarned(dailyRate, status, overtime) {
    const mult = status === 'P' ? 1 : status === 'H' ? 0.5 : 0;
    return num(dailyRate) * mult + num(overtime);
  }

  function getCarpenterSummaries() {
    return state.carpenters.map((c) => {
      const att = state.attendance.filter((a) => a.carpenterId === c.id);
      const workDays = att.reduce((sum, a) => sum + (a.status === 'P' ? 1 : a.status === 'H' ? 0.5 : 0), 0);
      const otTotal = att.reduce((sum, a) => sum + num(a.overtime), 0);
      const totalEarned = att.reduce((sum, a) => sum + num(a.earned), 0);
      const totalPaid = state.wagePayments
        .filter((p) => p.carpenterId === c.id)
        .reduce((sum, p) => sum + num(p.amount), 0);
      const addedAdvance = state.carpenterAdvances
        .filter((a) => a.carpenterId === c.id)
        .reduce((sum, a) => sum + num(a.amount), 0);
      const totalAdvance = num(c.startingAdvance) + addedAdvance;
      const netBalance = totalEarned - totalPaid - totalAdvance;
      return {
        carpenter: c,
        workDays,
        otTotal,
        totalEarned,
        totalPaid,
        totalAdvance,
        netBalance
      };
    });
  }

  function getSiteSummaries() {
    return state.sites.map((s) => {
      const laborCost = state.attendance
        .filter((a) => a.siteId === s.id)
        .reduce((sum, a) => sum + num(a.earned), 0);
      const advancesReceived = state.clientAdvances
        .filter((ca) => ca.siteId === s.id)
        .reduce((sum, ca) => sum + num(ca.amount), 0);
      const balance = advancesReceived - laborCost;
      return { site: s, laborCost, advancesReceived, balance };
    });
  }

  // --- Rendering ---
  function renderSelectOptions() {
    const siteOptions = ['<option value="">-- Select Client / Site --</option>']
      .concat(state.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`))
      .join('');

    $('attBatchSite').innerHTML = siteOptions;
    $('clientAdvSite').innerHTML = siteOptions;

    const carpOptions = ['<option value="">-- Select Carpenter --</option>']
      .concat(state.carpenters.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${money(c.dailyRate)}/day)</option>`))
      .join('');

    $('payCarpenter').innerHTML = carpOptions;
    $('advCarpenter').innerHTML = carpOptions;
  }

  function renderCarpenters() {
    const wrap = $('carpentersTableWrap');
    if (state.carpenters.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No carpenters added yet. Add your workers above.</div>';
      return;
    }

    const rows = state.carpenters
      .map(
        (c) => `
      <tr>
        <td><strong>${esc(c.name)}</strong></td>
        <td>${esc(c.phone || '—')}</td>
        <td>${money(c.dailyRate)}</td>
        <td>${money(c.startingAdvance)}</td>
        <td>
          <button class="btn btn-danger btn-sm" data-del-carp="${esc(c.id)}" type="button">Delete</button>
        </td>
      </tr>`
      )
      .join('');

    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Phone</th>
              <th>Daily Wage</th>
              <th>Starting Advance</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  // In-memory draft for attendance entry rows
  const attDraft = {};

  function renderAttendanceEntry() {
    const list = $('attendanceEntryList');
    if (state.carpenters.length === 0) {
      list.innerHTML = '<div class="empty-state">No carpenters available. Please add carpenters in Tab 1 first.</div>';
      return;
    }

    const batchSite = $('attBatchSite').value;
    const siteOpts = (selectedId) =>
      ['<option value="">-- No Site --</option>']
        .concat(
          state.sites.map(
            (s) =>
              `<option value="${esc(s.id)}" ${s.id === selectedId ? 'selected' : ''}>${esc(s.name)}</option>`
          )
        )
        .join('');

    list.innerHTML = `<div class="att-list">${state.carpenters
      .map((c) => {
        if (!attDraft[c.id]) {
          attDraft[c.id] = { status: 'P', siteId: batchSite || '', overtime: 0 };
        }
        const d = attDraft[c.id];
        const earned = computeEarned(c.dailyRate, d.status, d.overtime);
        return `
        <div class="att-row" data-carp-id="${esc(c.id)}">
          <div class="att-name">
            <strong>${esc(c.name)}</strong>
            <span>Wage: ${money(c.dailyRate)}/day • Est: <b class="att-est">${money(earned)}</b></span>
          </div>
          <div class="att-status-group">
            ${['P', 'H', 'A']
              .map(
                (st) =>
                  `<button type="button" class="status-chip ${d.status === st ? 'active-' + st : ''}" data-set-status="${st}">${st}</button>`
              )
              .join('')}
          </div>
          <div class="form-group">
            <select class="att-row-site">${siteOpts(d.siteId)}</select>
          </div>
          <div class="form-group">
            <input type="number" class="att-row-ot" min="0" step="1" placeholder="OT (₹)" value="${esc(d.overtime || '')}" />
          </div>
        </div>`;
      })
      .join('')}</div>`;
  }

  function renderAttendanceHistory() {
    const wrap = $('attendanceHistoryWrap');
    const query = ($('attFilterSearch').value || '').trim().toLowerCase();

    let entries = [...state.attendance].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (query) {
      entries = entries.filter((a) => {
        const cName = (findCarpenter(a.carpenterId)?.name || '').toLowerCase();
        const sName = (findSite(a.siteId)?.name || '').toLowerCase();
        return cName.includes(query) || sName.includes(query) || (a.date || '').includes(query);
      });
    }

    if (entries.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No attendance logged yet.</div>';
      return;
    }

    const rows = entries
      .map((a) => {
        const cName = findCarpenter(a.carpenterId)?.name || 'Deleted Carpenter';
        const sName = findSite(a.siteId)?.name || '—';
        const badgeClass = a.status === 'P' ? 'badge-p' : a.status === 'H' ? 'badge-h' : 'badge-a';
        const statusLabel = a.status === 'P' ? 'Present' : a.status === 'H' ? 'Half Day' : 'Absent';
        return `
        <tr>
          <td>${esc(a.date)}</td>
          <td><strong>${esc(cName)}</strong></td>
          <td><span class="badge ${badgeClass}">${statusLabel}</span></td>
          <td>${money(a.overtime)}</td>
          <td>${esc(sName)}</td>
          <td><strong>${money(a.earned)}</strong></td>
          <td><button class="btn btn-danger btn-sm" data-del-att="${esc(a.id)}" type="button">Delete</button></td>
        </tr>`;
      })
      .join('');

    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Carpenter</th>
              <th>Status</th>
              <th>OT</th>
              <th>Client / Site</th>
              <th>Earned</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  function renderSites() {
    const wrap = $('sitesTableWrap');
    if (state.sites.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No clients or sites added yet.</div>';
      return;
    }

    const summaries = getSiteSummaries();
    const rows = summaries
      .map(({ site, laborCost, advancesReceived, balance }) => {
        return `
        <tr>
          <td><strong>${esc(site.name)}</strong><br><small style="color:var(--muted)">${esc(site.address || '')}</small></td>
          <td>${esc(site.contactPerson || '—')}<br><small style="color:var(--muted)">${esc(site.phone || '')}</small></td>
          <td>${money(advancesReceived)}</td>
          <td>${money(laborCost)}</td>
          <td class="${balance >= 0 ? 'text-pos' : 'text-neg'}">${money(balance)}</td>
          <td><button class="btn btn-danger btn-sm" data-del-site="${esc(site.id)}" type="button">Delete</button></td>
        </tr>`;
      })
      .join('');

    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Client / Site</th>
              <th>Contact</th>
              <th>Client Advances</th>
              <th>Labor Cost</th>
              <th>Site Balance</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  function renderReports() {
    const summaries = getCarpenterSummaries();
    const siteSummaries = getSiteSummaries();

    // KPIs
    const totalEarned = summaries.reduce((s, r) => s + r.totalEarned, 0);
    const totalPaid = summaries.reduce((s, r) => s + r.totalPaid, 0);
    const totalAdv = summaries.reduce((s, r) => s + r.totalAdvance, 0);
    const netPayable = summaries.reduce((s, r) => s + r.netBalance, 0);

    $('reportsKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Total Earned</div><div class="kpi-value">${money(totalEarned)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Total Paid</div><div class="kpi-value">${money(totalPaid)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Total Advances</div><div class="kpi-value">${money(totalAdv)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Net Balance</div><div class="kpi-value">${money(netPayable)}</div></div>
    `;

    // Carpenter Financial Summary
    const cWrap = $('carpenterSummaryWrap');
    if (summaries.length === 0) {
      cWrap.innerHTML = '<div class="empty-state">No carpenter records available.</div>';
    } else {
      cWrap.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Carpenter</th>
                <th>Work Days</th>
                <th>OT / Extra</th>
                <th>Total Earned</th>
                <th>Paid</th>
                <th>Advance</th>
                <th>Net Balance</th>
              </tr>
            </thead>
            <tbody>
              ${summaries
                .map(
                  (r) => `
                <tr>
                  <td><strong>${esc(r.carpenter.name)}</strong></td>
                  <td>${r.workDays}</td>
                  <td>${money(r.otTotal)}</td>
                  <td>${money(r.totalEarned)}</td>
                  <td>${money(r.totalPaid)}</td>
                  <td>${money(r.totalAdvance)}</td>
                  <td class="${r.netBalance >= 0 ? 'text-pos' : 'text-neg'}">${money(r.netBalance)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    }

    // Client Account Summaries
    const clWrap = $('clientSummaryWrap');
    if (siteSummaries.length === 0) {
      clWrap.innerHTML = '<div class="empty-state">No client accounts available.</div>';
    } else {
      clWrap.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Client / Site</th>
                <th>Advances Received</th>
                <th>Labor Cost</th>
                <th>Balance</th>
              </tr>
            </thead>
            <tbody>
              ${siteSummaries
                .map(
                  (s) => `
                <tr>
                  <td><strong>${esc(s.site.name)}</strong></td>
                  <td>${money(s.advancesReceived)}</td>
                  <td>${money(s.laborCost)}</td>
                  <td class="${s.balance >= 0 ? 'text-pos' : 'text-neg'}">${money(s.balance)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    }

    // Payment & Advance History
    const pWrap = $('paymentHistoryWrap');
    const allTx = [
      ...state.wagePayments.map((p) => ({ ...p, kind: 'Wage Paid' })),
      ...state.carpenterAdvances.map((a) => ({ ...a, kind: 'Advance' }))
    ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    if (allTx.length === 0) {
      pWrap.innerHTML = '<div class="empty-state">No wage payments recorded yet.</div>';
    } else {
      pWrap.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Carpenter</th>
                <th>Type</th>
                <th>Amount</th>
                <th>Note</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${allTx
                .map((tx) => {
                  const cName = findCarpenter(tx.carpenterId)?.name || 'Deleted Carpenter';
                  const delAttr = tx.kind === 'Wage Paid' ? `data-del-pay="${esc(tx.id)}"` : `data-del-adv="${esc(tx.id)}"`;
                  return `
                  <tr>
                    <td>${esc(tx.date)}</td>
                    <td><strong>${esc(cName)}</strong></td>
                    <td><span class="badge ${tx.kind === 'Wage Paid' ? 'badge-p' : 'badge-h'}">${tx.kind}</span></td>
                    <td><strong>${money(tx.amount)}</strong></td>
                    <td>${esc(tx.note || '—')}</td>
                    <td><button class="btn btn-danger btn-sm" ${delAttr} type="button">Delete</button></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`;
    }

    renderWeeklySummary();
  }

  function renderWeeklySummary() {
    const start = $('weekStart').value;
    const end = $('weekEnd').value;
    const wrap = $('weeklySummaryWrap');

    if (state.carpenters.length === 0) {
      wrap.innerHTML = '<div class="empty-state">Add carpenters and attendance to calculate weekly summary.</div>';
      return;
    }

    const rows = state.carpenters.map((c) => {
      const entries = state.attendance.filter(
        (a) => a.carpenterId === c.id && (!start || a.date >= start) && (!end || a.date <= end)
      );
      const days = entries.reduce((s, a) => s + (a.status === 'P' ? 1 : a.status === 'H' ? 0.5 : 0), 0);
      const earnings = entries.reduce((s, a) => s + num(a.earned), 0);
      return { name: c.name, days, earnings };
    });

    const grandTotal = rows.reduce((s, r) => s + r.earnings, 0);

    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Carpenter</th>
              <th>Days (${esc(start || '...')} to ${esc(end || '...')})</th>
              <th>Earnings</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r) => `
              <tr>
                <td><strong>${esc(r.name)}</strong></td>
                <td>${r.days}</td>
                <td><strong>${money(r.earnings)}</strong></td>
              </tr>`
              )
              .join('')}
            <tr style="background:#f8fafc;">
              <td colspan="2"><strong>Total Weekly Earnings</strong></td>
              <td><strong>${money(grandTotal)}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>`;
  }

  function renderCloudFields() {
    $('roomPinInput').value = activePin === 'default' ? '' : activePin;
    $('cloudDbUrlInput').value = cloudDbUrl;
  }

  function renderAll() {
    renderSelectOptions();
    renderCarpenters();
    renderAttendanceEntry();
    renderAttendanceHistory();
    renderSites();
    renderReports();
    renderCloudFields();
  }

  // --- Event Listeners ---
  function bindEvents() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    $('headerSyncPill').addEventListener('click', () => switchTab('cloud'));

    // Add Carpenter
    $('carpenterForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('cName').value.trim();
      const rate = num($('cRate').value);
      if (!name || rate < 0) return;
      state.carpenters.push({
        id: uid(),
        name,
        phone: $('cPhone').value.trim(),
        dailyRate: rate,
        startingAdvance: num($('cAdvance').value),
        createdAt: new Date().toISOString()
      });
      e.target.reset();
      $('cAdvance').value = '0';
      saveData();
      renderAll();
      showToast('Carpenter saved.');
    });

    // Delete Carpenter
    $('carpentersTableWrap').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del-carp]');
      if (!btn) return;
      const id = btn.dataset.delCarp;
      if (!confirm('Delete this carpenter?')) return;
      state.carpenters = state.carpenters.filter((c) => c.id !== id);
      delete attDraft[id];
      saveData();
      renderAll();
      showToast('Carpenter deleted.');
    });

    // Batch Site selection
    $('attBatchSite').addEventListener('change', () => {
      const siteId = $('attBatchSite').value;
      state.carpenters.forEach((c) => {
        if (!attDraft[c.id]) attDraft[c.id] = { status: 'P', siteId: '', overtime: 0 };
        attDraft[c.id].siteId = siteId;
      });
      renderAttendanceEntry();
    });

    // Attendance draft interactions
    $('attendanceEntryList').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-set-status]');
      if (!chip) return;
      const row = chip.closest('.att-row');
      const carpId = row.dataset.carpId;
      attDraft[carpId].status = chip.dataset.setStatus;
      renderAttendanceEntry();
    });

    $('attendanceEntryList').addEventListener('change', (e) => {
      const row = e.target.closest('.att-row');
      if (!row) return;
      const carpId = row.dataset.carpId;
      if (e.target.classList.contains('att-row-site')) {
        attDraft[carpId].siteId = e.target.value;
      }
      if (e.target.classList.contains('att-row-ot')) {
        attDraft[carpId].overtime = num(e.target.value);
        const c = findCarpenter(carpId);
        if (c) {
          row.querySelector('.att-est').textContent = money(
            computeEarned(c.dailyRate, attDraft[carpId].status, attDraft[carpId].overtime)
          );
        }
      }
    });

    // Save Attendance
    $('saveAttendanceBtn').addEventListener('click', () => {
      if (state.carpenters.length === 0) {
        showToast('Add carpenters first.');
        return;
      }
      const date = $('attDate').value || todayISO();
      state.carpenters.forEach((c) => {
        const d = attDraft[c.id] || { status: 'P', siteId: '', overtime: 0 };
        const earned = computeEarned(c.dailyRate, d.status, d.overtime);
        state.attendance.push({
          id: uid(),
          date,
          carpenterId: c.id,
          siteId: d.siteId || '',
          status: d.status,
          overtime: num(d.overtime),
          earned
        });
      });
      saveData();
      renderAll();
      showToast('Attendance saved for ' + date);
    });

    // Attendance filter & delete
    $('attFilterSearch').addEventListener('input', renderAttendanceHistory);
    $('attendanceHistoryWrap').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del-att]');
      if (!btn) return;
      state.attendance = state.attendance.filter((a) => a.id !== btn.dataset.delAtt);
      saveData();
      renderAll();
      showToast('Attendance entry deleted.');
    });

    // Quick Add Site Modal
    $('openQuickSiteBtn').addEventListener('click', () => {
      $('quickSiteModal').classList.add('open');
      $('qsName').focus();
    });
    $('cancelQuickSiteBtn').addEventListener('click', () => {
      $('quickSiteModal').classList.remove('open');
    });
    $('quickSiteModal').addEventListener('click', (e) => {
      if (e.target === $('quickSiteModal')) $('quickSiteModal').classList.remove('open');
    });
    $('quickSiteForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('qsName').value.trim();
      if (!name) return;
      const newSite = {
        id: uid(),
        name,
        contactPerson: $('qsCare').value.trim(),
        phone: $('qsPhone').value.trim(),
        address: '',
        createdAt: new Date().toISOString()
      };
      state.sites.push(newSite);
      state.carpenters.forEach((c) => {
        if (!attDraft[c.id]) attDraft[c.id] = { status: 'P', siteId: '', overtime: 0 };
        attDraft[c.id].siteId = newSite.id;
      });
      e.target.reset();
      $('quickSiteModal').classList.remove('open');
      saveData();
      renderAll();
      $('attBatchSite').value = newSite.id;
      showToast('Site added & applied.');
    });

    // Add Site
    $('siteForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('sName').value.trim();
      if (!name) return;
      state.sites.push({
        id: uid(),
        name,
        contactPerson: $('sCare').value.trim(),
        phone: $('sPhone').value.trim(),
        address: $('sAddress').value.trim(),
        createdAt: new Date().toISOString()
      });
      e.target.reset();
      saveData();
      renderAll();
      showToast('Client / Site saved.');
    });

    // Delete Site
    $('sitesTableWrap').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del-site]');
      if (!btn) return;
      if (!confirm('Delete this client/site?')) return;
      state.sites = state.sites.filter((s) => s.id !== btn.dataset.delSite);
      saveData();
      renderAll();
      showToast('Client / Site deleted.');
    });

    // Client Advance
    $('clientAdvanceForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const siteId = $('clientAdvSite').value;
      const amount = num($('clientAdvAmount').value);
      if (!siteId || amount <= 0) return;
      state.clientAdvances.push({
        id: uid(),
        siteId,
        date: $('clientAdvDate').value || todayISO(),
        amount,
        note: $('clientAdvNote').value.trim()
      });
      $('clientAdvAmount').value = '';
      $('clientAdvNote').value = '';
      saveData();
      renderAll();
      showToast('Client advance recorded.');
    });

    // Wage Payment
    $('wagePaymentForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const carpenterId = $('payCarpenter').value;
      const amount = num($('payAmount').value);
      if (!carpenterId || amount <= 0) return;
      state.wagePayments.push({
        id: uid(),
        carpenterId,
        date: $('payDate').value || todayISO(),
        amount,
        note: $('payNote').value.trim()
      });
      $('payAmount').value = '';
      $('payNote').value = '';
      saveData();
      renderAll();
      showToast('Wage payment recorded.');
    });

    // Carpenter Advance
    $('carpenterAdvanceForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const carpenterId = $('advCarpenter').value;
      const amount = num($('advAmount').value);
      if (!carpenterId || amount <= 0) return;
      state.carpenterAdvances.push({
        id: uid(),
        carpenterId,
        date: $('advDate').value || todayISO(),
        amount,
        note: $('advNote').value.trim()
      });
      $('advAmount').value = '';
      $('advNote').value = '';
      saveData();
      renderAll();
      showToast('Advance recorded.');
    });

    // Delete Payment / Advance
    $('paymentHistoryWrap').addEventListener('click', (e) => {
      const payBtn = e.target.closest('[data-del-pay]');
      if (payBtn) {
        state.wagePayments = state.wagePayments.filter((p) => p.id !== payBtn.dataset.delPay);
        saveData();
        renderAll();
        showToast('Payment deleted.');
        return;
      }
      const advBtn = e.target.closest('[data-del-adv]');
      if (advBtn) {
        state.carpenterAdvances = state.carpenterAdvances.filter((a) => a.id !== advBtn.dataset.delAdv);
        saveData();
        renderAll();
        showToast('Advance deleted.');
      }
    });

    // Weekly Summary & Print
    $('calcWeekBtn').addEventListener('click', renderWeeklySummary);
    $('printSummaryBtn').addEventListener('click', () => window.print());

    // Cloud Sync Controls
    $('connectPinBtn').addEventListener('click', async () => {
      activePin = sanitizePin($('roomPinInput').value);
      cloudDbUrl = normalizeDbUrl($('cloudDbUrlInput').value);
      saveMeta();
      loadLocalData();
      renderAll();
      if (cloudDbUrl && activePin !== 'default') {
        await downloadFromCloud();
      } else {
        setSyncStatus('', activePin === 'default' ? 'Local Mode' : `PIN: ${activePin} (Local)`);
        showToast('PIN updated.');
      }
    });

    $('downloadCloudBtn').addEventListener('click', () => {
      activePin = sanitizePin($('roomPinInput').value);
      cloudDbUrl = normalizeDbUrl($('cloudDbUrlInput').value);
      saveMeta();
      downloadFromCloud();
    });

    $('uploadCloudBtn').addEventListener('click', () => {
      activePin = sanitizePin($('roomPinInput').value);
      cloudDbUrl = normalizeDbUrl($('cloudDbUrlInput').value);
      saveMeta();
      uploadToCloud();
    });

    $('copyPhoneLinkBtn').addEventListener('click', async () => {
      const pin = sanitizePin($('roomPinInput').value || activePin);
      const db = normalizeDbUrl($('cloudDbUrlInput').value || cloudDbUrl);
      const url = new URL(window.location.href);
      url.search = '';
      if (pin !== 'default') url.searchParams.set('pin', pin);
      if (db) url.searchParams.set('db', db);
      try {
        await navigator.clipboard.writeText(url.toString());
        showToast('1-Click Phone Link copied!');
      } catch {
        prompt('Copy this link for your phone/PC:', url.toString());
      }
    });

    // PWA Install
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
    });

    $('installPwaBtn').addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
      } else {
        showToast('Use Chrome/Edge menu → "Install App" or "Add to Home Screen".');
      }
    });

    // Backup & Restore
    $('exportBackupBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `carpenter-app-backup-${todayISO()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      showToast('Backup downloaded.');
    });

    $('restoreFileInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          state = {
            ...EMPTY_DATA(),
            ...parsed,
            carpenters: Array.isArray(parsed.carpenters) ? parsed.carpenters : [],
            sites: Array.isArray(parsed.sites) ? parsed.sites : [],
            attendance: Array.isArray(parsed.attendance) ? parsed.attendance : [],
            wagePayments: Array.isArray(parsed.wagePayments) ? parsed.wagePayments : [],
            carpenterAdvances: Array.isArray(parsed.carpenterAdvances) ? parsed.carpenterAdvances : [],
            clientAdvances: Array.isArray(parsed.clientAdvances) ? parsed.clientAdvances : []
          };
          saveData();
          renderAll();
          showToast('Backup restored successfully!');
        } catch {
          showToast('Invalid JSON backup file.');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('clearLocalDataBtn').addEventListener('click', () => {
      if (!confirm('Delete all local data for the current PIN? This cannot be undone.')) return;
      state = EMPTY_DATA();
      localStorage.removeItem(dataStorageKey(activePin));
      renderAll();
      showToast('Local data cleared.');
    });
  }

  // --- Init ---
  function init() {
    $('attDate').value = todayISO();
    $('clientAdvDate').value = todayISO();
    $('payDate').value = todayISO();
    $('advDate').value = todayISO();
    $('weekStart').value = shiftDaysISO(-6);
    $('weekEnd').value = todayISO();

    loadMetaFromUrlAndStorage();
    loadLocalData();
    bindEvents();
    renderAll();

    if (cloudDbUrl && activePin !== 'default') {
      downloadFromCloud({ silent: true });
    } else if (activePin !== 'default') {
      setSyncStatus('', `PIN: ${activePin} (Local)`);
    } else {
      setSyncStatus('', 'Local Mode');
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
