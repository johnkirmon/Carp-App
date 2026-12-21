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
  const currentWeekMondayISO = () => {
    const d = new Date();
    const day = d.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    return shiftDaysISO(diffToMon);
  };
  const currentWeekSundayISO = () => {
    const d = new Date();
    const day = d.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    return shiftDaysISO(diffToMon + 6);
  };
  const fmtDate = (iso) => {
    if (!iso) return '';
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso);
  };
  const dayLabel = (iso) => {
    if (!iso) return '';
    const d = new Date(iso + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return fmtDate(iso);
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return `${fmtDate(iso)} (${days[d.getDay()]})`;
  };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const money = (v) =>
    '₹' + num(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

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
    invoices: [],
    lockedDates: {},
    savedInvoiceItems: [],
    materialRequests: [],
    savedMaterials: [],
    savedMaterialsSeeded: false,
    designSketches: [],
    invoiceDraft: null,
    lastBatchSite: '',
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
        clientAdvances: Array.isArray(parsed.clientAdvances) ? parsed.clientAdvances : [],
        invoices: Array.isArray(parsed.invoices) ? parsed.invoices : [],
        lockedDates: parsed.lockedDates && typeof parsed.lockedDates === 'object' ? parsed.lockedDates : {},
        savedInvoiceItems: Array.isArray(parsed.savedInvoiceItems) ? parsed.savedInvoiceItems : [],
        materialRequests: Array.isArray(parsed.materialRequests) ? parsed.materialRequests : [],
        savedMaterials: Array.isArray(parsed.savedMaterials) ? parsed.savedMaterials : [],
        designSketches: Array.isArray(parsed.designSketches) ? parsed.designSketches : [],
        invoiceDraft: parsed.invoiceDraft && typeof parsed.invoiceDraft === 'object' ? parsed.invoiceDraft : null,
        lastBatchSite: typeof parsed.lastBatchSite === 'string' ? parsed.lastBatchSite : ''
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
          clientAdvances: Array.isArray(remote.clientAdvances) ? remote.clientAdvances : [],
          invoices: Array.isArray(remote.invoices) ? remote.invoices : [],
          lockedDates: remote.lockedDates && typeof remote.lockedDates === 'object' ? remote.lockedDates : {},
          savedInvoiceItems: Array.isArray(remote.savedInvoiceItems) ? remote.savedInvoiceItems : [],
          materialRequests: Array.isArray(remote.materialRequests) ? remote.materialRequests : [],
          savedMaterials: Array.isArray(remote.savedMaterials) ? remote.savedMaterials : [],
          savedMaterialsSeeded: remote.savedMaterialsSeeded || false,
          designSketches: Array.isArray(remote.designSketches) ? remote.designSketches : [],
          invoiceDraft: remote.invoiceDraft && typeof remote.invoiceDraft === 'object' ? remote.invoiceDraft : null,
          lastBatchSite: typeof remote.lastBatchSite === 'string' ? remote.lastBatchSite : ''
        };
        localStorage.setItem(dataStorageKey(activePin), JSON.stringify(state));
        restoreInvoiceDraft();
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
      const isMatch = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isMatch);
      if (isMatch) {
        const grp = btn.closest('.nav-accordion-group');
        if (grp) {
          grp.classList.add('open');
          const toggle = grp.querySelector('.nav-group-toggle');
          if (toggle) toggle.setAttribute('aria-expanded', 'true');
        }
      }
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
  }

  // --- Helpers for Lookups & Calculations ---
  const findCarpenter = (id) => state.carpenters.find((c) => c.id === id);
  const findSite = (id) => state.sites.find((s) => s.id === id);

  function computeEarned(dailyRate, status, overtime, extraAmount) {
    const mult = status === 'P' ? 1 : status === 'H' ? 0.5 : 0;
    return num(dailyRate) * mult + num(overtime) + num(extraAmount);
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
    if (state.lastBatchSite && state.sites.some((s) => s.id === state.lastBatchSite)) {
      $('attBatchSite').value = state.lastBatchSite;
    }
    $('clientAdvSite').innerHTML = siteOptions;
    if ($('invSiteSelect')) {
      const prev = $('invSiteSelect').value;
      $('invSiteSelect').innerHTML = siteOptions;
      $('invSiteSelect').value = prev;
    }
    if ($('skSiteSelect')) {
      const prevSk = $('skSiteSelect').value;
      $('skSiteSelect').innerHTML = ['<option value="">-- Select Site (Optional) --</option>']
        .concat(state.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`))
        .join('');
      $('skSiteSelect').value = prevSk;
    }
    if ($('skFilterSite')) {
      const prevSkF = $('skFilterSite').value;
      $('skFilterSite').innerHTML = ['<option value="">All Sites</option>']
        .concat(state.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`))
        .join('');
      $('skFilterSite').value = prevSkF;
    }
    if ($('matSiteSelect')) {
      const prevMatSite = $('matSiteSelect').value;
      $('matSiteSelect').innerHTML = siteOptions;
      $('matSiteSelect').value = prevMatSite;
    }
    if ($('matFilterSite')) {
      const prevMatFilter = $('matFilterSite').value;
      $('matFilterSite').innerHTML = ['<option value="">All Sites</option>']
        .concat(state.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`))
        .join('');
      $('matFilterSite').value = prevMatFilter;
    }
    if ($('matIndentSite')) {
      const prevIndentSite = $('matIndentSite').value;
      $('matIndentSite').innerHTML = ['<option value="">All Sites</option>']
        .concat(state.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`))
        .join('');
      $('matIndentSite').value = prevIndentSite;
    }
    if ($('impMatSite')) {
      const prevImpSite = $('impMatSite').value;
      $('impMatSite').innerHTML = ['<option value="">-- Save to Material List Only --</option>']
        .concat(state.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`))
        .join('');
      $('impMatSite').value = prevImpSite;
    }

    const carpOptions = ['<option value="">-- Select Carpenter --</option>']
      .concat(state.carpenters.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${money(c.dailyRate)}/day)</option>`))
      .join('');

    $('payCarpenter').innerHTML = carpOptions;
    $('advCarpenter').innerHTML = carpOptions;

    if ($('repFilterSite')) {
      const prevSite = $('repFilterSite').value;
      $('repFilterSite').innerHTML = ['<option value="">All Sites</option>']
        .concat(state.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`))
        .join('');
      $('repFilterSite').value = prevSite;
    }
    if ($('repFilterCarp')) {
      const prevCarp = $('repFilterCarp').value;
      $('repFilterCarp').innerHTML = ['<option value="">All Carpenters</option>']
        .concat(state.carpenters.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`))
        .join('');
      $('repFilterCarp').value = prevCarp;
    }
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
        <td><button type="button" class="name-link" data-open-carp="${esc(c.id)}">${esc(c.name)}</button></td>
        <td>${esc(c.phone || '—')}</td>
        <td>${money(c.dailyRate)}</td>
        <td>
          <button class="btn btn-secondary btn-sm" data-edit-carp="${esc(c.id)}" type="button">Edit</button>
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
              <th>Action</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  // In-memory draft for attendance entry rows
  const attDraft = {};

  function computeOtAmount(dailyRate, status, otMode) {
    if (status === 'A') return 0;
    if (otMode === 'full') return num(dailyRate);
    if (otMode === 'half') return num(dailyRate) * 0.5;
    return 0;
  }

  function isDateLocked(date) {
    return Boolean(date && state.lockedDates && state.lockedDates[date]);
  }

  function loadDraftFromDate(date) {
    const existing = state.attendance.filter((a) => a.date === date);
    const batchSite = $('attBatchSite') ? $('attBatchSite').value : '';
    state.carpenters.forEach((c) => {
      const recs = existing.filter((a) => a.carpenterId === c.id);
      if (recs.length >= 2) {
        attDraft[c.id] = {
          status: 'H',
          splitMode: true,
          siteId: recs[0].siteId || '',
          siteId2: recs[1].siteId || '',
          otMode: recs[0].otMode || 'none',
          extraAmount: num(recs[0].extraAmount) + num(recs[1].extraAmount)
        };
      } else if (recs.length === 1) {
        attDraft[c.id] = {
          status: recs[0].status || 'P',
          splitMode: false,
          siteId: recs[0].siteId || '',
          siteId2: '',
          otMode: recs[0].otMode || 'none',
          extraAmount: num(recs[0].extraAmount)
        };
      } else {
        attDraft[c.id] = { status: 'P', splitMode: false, siteId: batchSite || '', siteId2: '', otMode: 'none', extraAmount: 0 };
      }
    });
  }

  function renderAttendanceEntry() {
    const list = $('attendanceEntryList');
    const dateVal = $('attDate') ? $('attDate').value || todayISO() : todayISO();
    const locked = isDateLocked(dateVal);
    if ($('attLockBanner')) $('attLockBanner').style.display = locked ? 'flex' : 'none';
    if ($('saveAttendanceBtn')) {
      $('saveAttendanceBtn').disabled = locked;
      $('saveAttendanceBtn').textContent = locked ? '🔒 Attendance Locked' : '🔒 Save & Lock Attendance';
    }

    if (state.carpenters.length === 0) {
      list.innerHTML = '<div class="empty-state">No carpenters available. Please add carpenters in Tab 4 (Carpenters &amp; Sites) first.</div>';
      renderAttendanceLiveMeter();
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
          attDraft[c.id] = { status: 'P', splitMode: false, siteId: batchSite || '', siteId2: '', otMode: 'none', extraAmount: 0 };
        }
        const d = attDraft[c.id];
        const isTicked = d.status !== 'A';
        const otAmt = computeOtAmount(c.dailyRate, d.status, d.otMode);
        const half2Earned = d.splitMode && isTicked ? num(c.dailyRate) * 0.5 : 0;
        const earned = computeEarned(c.dailyRate, d.status, otAmt, d.extraAmount) + half2Earned;
        const tickText = d.splitMode ? '½ + ½ Split' : d.status === 'H' ? 'Half Day' : isTicked ? 'Present' : 'Absent';
        return `
        <div class="att-row ${locked ? 'locked' : ''}" data-carp-id="${esc(c.id)}">
          <div class="att-name">
            <button type="button" class="name-link" data-open-carp="${esc(c.id)}">${esc(c.name)}</button>
            <span>Wage: ${money(c.dailyRate)}/day • Est: <b class="att-est">${money(earned)}</b></span>
          </div>
          <div class="att-tick-wrap">
            <label class="att-tick-label ${isTicked ? 'checked' : ''}">
              <input type="checkbox" class="att-tick-cb" ${isTicked ? 'checked' : ''} ${locked ? 'disabled' : ''} />
              <span>${tickText}</span>
            </label>
            <button type="button" class="att-half-btn ${d.status === 'H' && !d.splitMode ? 'active' : ''}" data-toggle-half="${esc(c.id)}" ${locked ? 'disabled' : ''} title="Toggle Half Day">½ Half</button>
            <button type="button" class="att-half-btn ${d.splitMode ? 'active' : ''}" data-toggle-split="${esc(c.id)}" ${locked ? 'disabled' : ''} title="Split Half Day across 2 different sites">⇄ Split 2 Sites</button>
          </div>
          <div class="form-group">
            <select class="att-row-site" ${locked ? 'disabled' : ''}>${siteOpts(d.siteId)}</select>
          </div>
          <div class="form-group">
            <select class="att-row-ot-mode" ${!isTicked || locked ? 'disabled' : ''}>
              <option value="none" ${d.otMode === 'none' ? 'selected' : ''}>No OT (₹0.00)</option>
              <option value="half" ${d.otMode === 'half' ? 'selected' : ''}>Half OT (+${money(c.dailyRate * 0.5)})</option>
              <option value="full" ${d.otMode === 'full' ? 'selected' : ''}>Full OT (+${money(c.dailyRate)})</option>
            </select>
          </div>
          <div class="form-group">
            <input type="number" class="att-row-extra" step="1" placeholder="Extra ₹" title="Additional Amount (₹)" value="${esc(d.extraAmount || 0)}" ${locked ? 'disabled' : ''} />
          </div>
          ${
            d.splitMode && isTicked
              ? `<div class="att-split-bar">
                   <span><strong>2nd Half Day Site:</strong></span>
                   <select class="att-row-site2" ${locked ? 'disabled' : ''}>${siteOpts(d.siteId2)}</select>
                   <span class="badge badge-h">½ Half (+${money(c.dailyRate * 0.5)})</span>
                 </div>`
              : ''
          }
        </div>`;
      })
      .join('')}</div>`;
    renderAttendanceLiveMeter();
  }

  function renderAttendanceLiveMeter() {
    const meter = $('attLiveMeter');
    if (!meter) return;
    if (state.carpenters.length === 0) {
      meter.innerHTML = '';
      return;
    }
    let pCount = 0;
    let hCount = 0;
    let aCount = 0;
    let otCount = 0;
    let estTotal = 0;
    state.carpenters.forEach((c) => {
      const d = attDraft[c.id] || { status: 'P', splitMode: false, otMode: 'none', extraAmount: 0 };
      if (d.splitMode && d.status !== 'A') {
        hCount += 2;
      } else if (d.status === 'P') {
        pCount += 1;
      } else if (d.status === 'H') {
        hCount += 1;
      } else {
        aCount += 1;
      }
      if (d.status !== 'A' && d.otMode !== 'none') otCount += 1;
      const otAmt = computeOtAmount(c.dailyRate, d.status, d.otMode);
      const half2 = d.splitMode && d.status !== 'A' ? num(c.dailyRate) * 0.5 : 0;
      estTotal += computeEarned(c.dailyRate, d.status, otAmt, d.extraAmount) + half2;
    });
    meter.innerHTML = `
      <span class="meter-pill p">✓ Present: ${pCount}</span>
      <span class="meter-pill h">½ Half: ${hCount}</span>
      <span class="meter-pill a">✕ Absent: ${aCount}</span>
      <span class="meter-pill ot">⚡ OT: ${otCount}</span>
      <span class="meter-pill tot">Est. Today: ${money(estTotal)}</span>
    `;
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

    // Group by Date First (newest date first)
    const byDate = new Map();
    entries.forEach((a) => {
      const d = a.date || 'Unknown';
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push(a);
    });

    const rows = [...byDate.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([date, list]) => {
        const locked = isDateLocked(date);
        const pCnt = list.filter((x) => x.status === 'P').length;
        const hCnt = list.filter((x) => x.status === 'H').length;
        const aCnt = list.filter((x) => x.status === 'A').length;
        const dayTotal = list.reduce((s, x) => s + num(x.earned), 0);
        const namesHtml = list
          .filter((x) => x.status !== 'A')
          .map((x) => {
            const cName = findCarpenter(x.carpenterId)?.name || 'Deleted';
            return `<button type="button" class="name-link" data-open-carp="${esc(x.carpenterId)}">${esc(cName)}</button>`;
          })
          .join(', ') || '<span style="color:var(--muted)">All Absent</span>';
        const statusSummary = [
          pCnt ? `<span class="badge badge-p">${pCnt} P</span>` : '',
          hCnt ? `<span class="badge badge-h">${hCnt} H</span>` : '',
          aCnt ? `<span class="badge badge-a">${aCnt} A</span>` : ''
        ].filter(Boolean).join(' ');

        return `
        <tr>
          <td>
            <button type="button" class="date-link" data-open-date="${esc(date)}">${esc(dayLabel(date))}</button>
            <div style="margin-top:3px;"><span class="badge ${locked ? 'badge-h' : 'badge-p'}">${locked ? '🔒 Locked' : '🔓 Open'}</span></div>
          </td>
          <td>${namesHtml}</td>
          <td>${statusSummary}</td>
          <td><strong>${money(dayTotal)}</strong></td>
          <td>
            <div class="btn-row" style="gap:6px;">
              <button class="btn btn-secondary btn-sm" data-open-date="${esc(date)}" type="button">Full Details / Edit</button>
              <button class="btn btn-success btn-sm" data-wa-date="${esc(date)}" type="button">💬 WhatsApp</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');

    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date (Click for Full Details)</th>
              <th>Carpenters Present (Click Name)</th>
              <th>Count</th>
              <th>Day Total</th>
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

    const rows = state.sites
      .map((site) => {
        return `
        <tr>
          <td><button type="button" class="name-link" data-open-site="${esc(site.id)}">${esc(site.name)}</button></td>
          <td>${esc(site.contactPerson || '—')}<br><small style="color:var(--muted)">${esc(site.phone || '')}</small></td>
          <td>${esc(site.address || '—')}</td>
          <td>
            <button class="btn btn-secondary btn-sm" data-edit-site="${esc(site.id)}" type="button">Edit</button>
            <button class="btn btn-danger btn-sm" data-del-site="${esc(site.id)}" type="button">Delete</button>
          </td>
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
              <th>Address</th>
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
      <div class="kpi-card kpi-blue">
        <div class="kpi-top"><span class="kpi-label">Total Earned</span><span class="kpi-icon">💼</span></div>
        <div class="kpi-value">${money(totalEarned)}</div>
      </div>
      <div class="kpi-card kpi-green">
        <div class="kpi-top"><span class="kpi-label">Total Paid</span><span class="kpi-icon">💵</span></div>
        <div class="kpi-value">${money(totalPaid)}</div>
      </div>
      <div class="kpi-card kpi-amber">
        <div class="kpi-top"><span class="kpi-label">Total Advances</span><span class="kpi-icon">💳</span></div>
        <div class="kpi-value">${money(totalAdv)}</div>
      </div>
      <div class="kpi-card ${netPayable >= 0 ? 'kpi-teal' : 'kpi-red'}">
        <div class="kpi-top"><span class="kpi-label">Net Balance Due</span><span class="kpi-icon">⚖️</span></div>
        <div class="kpi-value">${money(netPayable)}</div>
      </div>
    `;

    renderReportsCharts(summaries, siteSummaries);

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
                <th>WhatsApp</th>
              </tr>
            </thead>
            <tbody>
              ${summaries
                .map(
                  (r) => `
                <tr>
                  <td><button type="button" class="name-link" data-open-carp="${esc(r.carpenter.id)}">${esc(r.carpenter.name)}</button></td>
                  <td>${r.workDays}</td>
                  <td>${money(r.otTotal)}</td>
                  <td>${money(r.totalEarned)}</td>
                  <td>${money(r.totalPaid)}</td>
                  <td>${money(r.totalAdvance)}</td>
                  <td class="${r.netBalance >= 0 ? 'text-pos' : 'text-neg'}">${money(r.netBalance)}</td>
                  <td><button class="btn btn-success btn-sm" data-wa-carp="${esc(r.carpenter.id)}" type="button">💬 Status</button></td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`;
    }

    // Site-Wise & Carpenter-Wise Attendance Report
    renderSiteCarpenterReport();

    // Client / Site-Wise Summary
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
                <th>Work Days</th>
                <th>OT Amount</th>
                <th>Labor Cost</th>
                <th>Advances Received</th>
                <th>Balance</th>
              </tr>
            </thead>
            <tbody>
              ${siteSummaries
                .map((s) => {
                  const sAtt = state.attendance.filter((a) => a.siteId === s.site.id);
                  const sDays = sAtt.reduce((sum, a) => sum + (a.status === 'P' ? 1 : a.status === 'H' ? 0.5 : 0), 0);
                  const sOt = sAtt.reduce((sum, a) => sum + num(a.overtime), 0);
                  return `
                <tr>
                  <td><button type="button" class="name-link" data-open-site="${esc(s.site.id)}">${esc(s.site.name)}</button></td>
                  <td>${sDays}</td>
                  <td>${money(sOt)}</td>
                  <td>${money(s.laborCost)}</td>
                  <td>${money(s.advancesReceived)}</td>
                  <td class="${s.balance >= 0 ? 'text-pos' : 'text-neg'}">${money(s.balance)}</td>
                </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`;
    }

    // Payment & Advance History (Wage Paid + Carpenter Advance + Client Advance)
    const pWrap = $('paymentHistoryWrap');
    const allTx = [
      ...state.wagePayments.map((p) => ({ ...p, kind: 'Wage Paid', personId: p.carpenterId, isSite: false })),
      ...state.carpenterAdvances.map((a) => ({ ...a, kind: 'Carp. Advance', personId: a.carpenterId, isSite: false })),
      ...state.clientAdvances.map((ca) => ({ ...ca, kind: 'Client Advance', personId: ca.siteId, isSite: true }))
    ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    if (allTx.length === 0) {
      pWrap.innerHTML = '<div class="empty-state">No payments or advances recorded yet.</div>';
    } else {
      pWrap.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Carpenter / Site</th>
                <th>Type</th>
                <th>Amount</th>
                <th>Received By</th>
                <th>Received From</th>
                <th>C/o</th>
                <th>Note</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${allTx
                .map((tx) => {
                  const nameBtn = tx.isSite
                    ? `<button type="button" class="name-link" data-open-site="${esc(tx.personId)}">${esc(findSite(tx.personId)?.name || 'Deleted Site')}</button>`
                    : `<button type="button" class="name-link" data-open-carp="${esc(tx.personId)}">${esc(findCarpenter(tx.personId)?.name || 'Deleted Carpenter')}</button>`;
                  const typeLabel =
                    tx.kind === 'Client Advance' ? (tx.paymentType || 'Advance Received') : tx.kind;
                  const badgeCls =
                    tx.kind === 'Wage Paid' ? 'badge-p' : tx.kind === 'Client Advance' ? 'badge-p' : 'badge-h';
                  const delAttr =
                    tx.kind === 'Wage Paid'
                      ? `data-del-pay="${esc(tx.id)}"`
                      : tx.kind === 'Client Advance'
                        ? `data-del-client-adv="${esc(tx.id)}"`
                        : `data-del-adv="${esc(tx.id)}"`;
                  return `
                  <tr>
                    <td>${esc(fmtDate(tx.date))}</td>
                    <td>${nameBtn}</td>
                    <td><span class="badge ${badgeCls}">${esc(typeLabel)}</span></td>
                    <td><strong>${money(tx.amount)}</strong></td>
                    <td>${esc(tx.receivedBy || '—')}</td>
                    <td>${esc(tx.receivedFrom || '—')}</td>
                    <td>${esc(tx.careOf || '—')}</td>
                    <td>${esc(tx.note || '—')}</td>
                    <td>
                      <div class="btn-row" style="gap:6px;">
                        <button class="btn btn-success btn-sm" data-wa-tx="${esc(tx.kind)}|${esc(tx.id)}" type="button">💬 Receipt</button>
                        <button class="btn btn-secondary btn-sm" data-edit-tx="${esc(tx.kind)}|${esc(tx.id)}" type="button">✏️ Edit</button>
                        <button class="btn btn-danger btn-sm" ${delAttr} type="button">Delete</button>
                      </div>
                    </td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`;
    }

    renderInlineAdvanceLists();
    renderClientAdvanceSummary();
    renderWeeklySummary();
  }

  function renderInlineAdvanceLists() {
    const carpWrap = $('carpAdvListWrap');
    if (carpWrap) {
      const advs = [...(state.carpenterAdvances || [])].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      if (advs.length === 0) {
        carpWrap.innerHTML = '<div class="helper-text" style="margin:0;">No carpenter advances recorded yet.</div>';
      } else {
        carpWrap.innerHTML = `
          <div style="font-weight:600;font-size:0.88rem;margin-bottom:6px;">Recorded Advances Given (${advs.length})</div>
          <div class="table-wrap" style="max-height:240px;overflow-y:auto;">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Carpenter</th>
                  <th>Amount</th>
                  <th>Note</th>
                  <th>Edit</th>
                </tr>
              </thead>
              <tbody>
                ${advs
                  .map((a) => {
                    const cName = findCarpenter(a.carpenterId)?.name || 'Deleted Carpenter';
                    return `<tr>
                      <td>${esc(fmtDate(a.date))}</td>
                      <td><button type="button" class="name-link" data-open-carp="${esc(a.carpenterId)}">${esc(cName)}</button></td>
                      <td><strong>${money(a.amount)}</strong></td>
                      <td>${esc(a.note || '—')}</td>
                      <td><button class="btn btn-secondary btn-sm" data-edit-tx="Carp. Advance|${esc(a.id)}" type="button">✏️ Edit</button></td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>`;
      }
    }

    const clientWrap = $('clientAdvListWrap');
    if (clientWrap) {
      const cAdvs = [...(state.clientAdvances || [])].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      if (cAdvs.length === 0) {
        clientWrap.innerHTML = '<div class="helper-text" style="margin:0;">No client payments or advances recorded yet.</div>';
      } else {
        clientWrap.innerHTML = `
          <div style="font-weight:600;font-size:0.88rem;margin-bottom:6px;">Recorded Client Advances &amp; Payments Received (${cAdvs.length})</div>
          <div class="table-wrap" style="max-height:260px;overflow-y:auto;">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Client / Site</th>
                  <th>Type</th>
                  <th>Amount</th>
                  <th>Received By</th>
                  <th>Edit</th>
                </tr>
              </thead>
              <tbody>
                ${cAdvs
                  .map((ca) => {
                    const sName = findSite(ca.siteId)?.name || 'Deleted Site';
                    const pType = ca.paymentType || 'Advance Received';
                    return `<tr>
                      <td>${esc(fmtDate(ca.date))}</td>
                      <td><button type="button" class="name-link" data-open-site="${esc(ca.siteId)}">${esc(sName)}</button></td>
                      <td><span class="badge badge-p">${esc(pType)}</span></td>
                      <td><strong>${money(ca.amount)}</strong></td>
                      <td>${esc(ca.receivedBy || '—')}</td>
                      <td><button class="btn btn-secondary btn-sm" data-edit-tx="Client Advance|${esc(ca.id)}" type="button">✏️ Edit</button></td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>`;
      }
    }
  }

  function renderClientAdvanceSummary() {
    const wrap = $('clientAdvSummaryWrap');
    if (!wrap) return;
    const advs = state.clientAdvances || [];
    if (advs.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No client advances recorded yet.</div>';
      return;
    }

    const totalAll = advs.reduce((s, a) => s + num(a.amount), 0);
    const byCo = new Map();
    const bySite = new Map();
    const byClient = new Map();

    advs.forEach((a) => {
      const site = findSite(a.siteId);
      const siteLabel = site?.name || 'Unassigned Site';
      const coLabel = (a.careOf || site?.contactPerson || 'Direct / No C/o').trim();
      const clientLabel = (a.receivedFrom || site?.name || 'Direct Client').trim();
      const amt = num(a.amount);

      byCo.set(coLabel, (byCo.get(coLabel) || 0) + amt);
      bySite.set(siteLabel, (bySite.get(siteLabel) || 0) + amt);
      byClient.set(clientLabel, (byClient.get(clientLabel) || 0) + amt);
    });

    const makeMiniTable = (title, map) => `
      <div class="chart-card" style="padding:12px;">
        <h3 style="margin:0 0 8px;font-size:0.92rem;">${title}</h3>
        <div class="table-wrap">
          <table style="min-width:220px;">
            <thead><tr><th>Name</th><th style="text-align:right;">Total</th></tr></thead>
            <tbody>
              ${[...map.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([k, v]) => `<tr><td><strong>${esc(k)}</strong></td><td style="text-align:right;"><strong>${money(v)}</strong></td></tr>`)
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;

    wrap.innerHTML = `
      <div style="margin-bottom:12px;">
        <span class="meter-pill p" style="font-size:0.92rem;padding:6px 14px;">Total Client Advances Received: ${money(totalAll)}</span>
      </div>
      <div class="charts-grid" style="margin-bottom:0;">
        ${makeMiniTable('👤 C/o-Wise Total', byCo)}
        ${makeMiniTable('🏠 Site-Wise Total', bySite)}
        ${makeMiniTable('🤝 Client / From-Wise Total', byClient)}
      </div>`;
  }

  function renderReportsCharts(summaries, siteSummaries) {
    const grid = $('reportsChartsGrid');
    if (!grid) return;

    // 1. Attendance Breakdown Donut
    const pCnt = state.attendance.filter((a) => a.status === 'P').length;
    const hCnt = state.attendance.filter((a) => a.status === 'H').length;
    const aCnt = state.attendance.filter((a) => a.status === 'A').length;
    const fullOtCnt = state.attendance.filter((a) => a.otMode === 'full').length;
    const halfOtCnt = state.attendance.filter((a) => a.otMode === 'half').length;
    const totalAtt = pCnt + hCnt + aCnt;

    const r = 46;
    const circ = 2 * Math.PI * r;
    const pLen = totalAtt ? (pCnt / totalAtt) * circ : 0;
    const hLen = totalAtt ? (hCnt / totalAtt) * circ : 0;
    const aLen = totalAtt ? (aCnt / totalAtt) * circ : 0;

    const donutHtml = `
      <div class="chart-card">
        <h3>📊 Attendance Breakdown <span class="chart-sub">${totalAtt} logs</span></h3>
        <div class="donut-wrap">
          <svg class="donut-svg" viewBox="0 0 120 120">
            <circle cx="60" cy="60" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="14"/>
            ${totalAtt ? `
              <circle cx="60" cy="60" r="${r}" fill="none" stroke="#16a34a" stroke-width="14"
                stroke-dasharray="${pLen} ${circ}" stroke-dashoffset="0" transform="rotate(-90 60 60)"/>
              <circle cx="60" cy="60" r="${r}" fill="none" stroke="#d97706" stroke-width="14"
                stroke-dasharray="${hLen} ${circ}" stroke-dashoffset="${-pLen}" transform="rotate(-90 60 60)"/>
              <circle cx="60" cy="60" r="${r}" fill="none" stroke="#dc2626" stroke-width="14"
                stroke-dasharray="${aLen} ${circ}" stroke-dashoffset="${-(pLen + hLen)}" transform="rotate(-90 60 60)"/>
            ` : ''}
            <text x="60" y="57" text-anchor="middle" font-size="16" font-weight="800" fill="#0f172a">${totalAtt}</text>
            <text x="60" y="72" text-anchor="middle" font-size="9" font-weight="600" fill="#64748b">ENTRIES</text>
          </svg>
          <div class="donut-legend">
            <div class="legend-row"><span><i class="legend-dot" style="background:#16a34a"></i>Present</span><strong>${pCnt}</strong></div>
            <div class="legend-row"><span><i class="legend-dot" style="background:#d97706"></i>Half Day</span><strong>${hCnt}</strong></div>
            <div class="legend-row"><span><i class="legend-dot" style="background:#dc2626"></i>Absent</span><strong>${aCnt}</strong></div>
            <div class="legend-row" style="border-top:1px dashed #e2e8f0;padding-top:6px;">
              <span>⚡ Full OT / Half OT</span><strong>${fullOtCnt} / ${halfOtCnt}</strong>
            </div>
          </div>
        </div>
      </div>`;

    // 2. Carpenter Earnings vs Settled Progress
    const maxEarned = Math.max(1, ...summaries.map((s) => s.totalEarned));
    const carpBarsHtml = summaries.length
      ? summaries
          .slice(0, 6)
          .map((s) => {
            const settled = s.totalPaid + s.totalAdvance;
            const earnedPct = Math.min(100, Math.round((s.totalEarned / maxEarned) * 100));
            const paidPctOfEarned = s.totalEarned > 0 ? Math.min(100, Math.round((settled / s.totalEarned) * 100)) : 0;
            return `
              <div>
                <div class="bar-item-head">
                  <strong>${esc(s.carpenter.name)}</strong>
                  <span>Earned ${money(s.totalEarned)} • Bal ${money(s.netBalance)}</span>
                </div>
                <div class="bar-track" title="Earned ${money(s.totalEarned)}, Paid+Adv ${money(settled)}">
                  <div class="bar-fill bar-fill-blue" style="width:${earnedPct}%;position:relative;">
                    <div class="bar-fill bar-fill-green" style="width:${paidPctOfEarned}%;"></div>
                  </div>
                </div>
              </div>`;
          })
          .join('')
      : '<div class="empty-state">Add carpenters &amp; attendance to see wage bars.</div>';

    const carpChartHtml = `
      <div class="chart-card">
        <h3>👷 Carpenter Wages <span class="chart-sub">Green = Paid+Adv</span></h3>
        <div class="bar-list">${carpBarsHtml}</div>
      </div>`;

    // 3. Site-Wise Labor Cost vs Client Advances
    const maxSiteVal = Math.max(1, ...siteSummaries.map((s) => Math.max(s.laborCost, s.advancesReceived)));
    const siteBarsHtml = siteSummaries.length
      ? siteSummaries
          .slice(0, 6)
          .map((s) => {
            const costPct = Math.min(100, Math.round((s.laborCost / maxSiteVal) * 100));
            const advPct = Math.min(100, Math.round((s.advancesReceived / maxSiteVal) * 100));
            return `
              <div>
                <div class="bar-item-head">
                  <strong>${esc(s.site.name)}</strong>
                  <span>Cost ${money(s.laborCost)} / Adv ${money(s.advancesReceived)}</span>
                </div>
                <div class="bar-track" style="margin-bottom:4px;" title="Labor Cost: ${money(s.laborCost)}">
                  <div class="bar-fill bar-fill-amber" style="width:${costPct}%"></div>
                </div>
                <div class="bar-track" title="Client Advances: ${money(s.advancesReceived)}">
                  <div class="bar-fill bar-fill-teal" style="width:${advPct}%"></div>
                </div>
              </div>`;
          })
          .join('')
      : '<div class="empty-state">Add client sites to see cost vs advance bars.</div>';

    const siteChartHtml = `
      <div class="chart-card">
        <h3>🏠 Site Cost vs Advances <span class="chart-sub">Amber = Cost • Teal = Adv</span></h3>
        <div class="bar-list">${siteBarsHtml}</div>
      </div>`;

    grid.innerHTML = donutHtml + carpChartHtml + siteChartHtml;
  }

  function renderSiteCarpenterReport() {
    const wrap = $('siteCarpenterReportWrap');
    if (!wrap) return;
    const fSite = $('repFilterSite') ? $('repFilterSite').value : '';
    const fCarp = $('repFilterCarp') ? $('repFilterCarp').value : '';
    const fStart = $('repStart') ? $('repStart').value : '';
    const fEnd = $('repEnd') ? $('repEnd').value : '';

    const filtered = state.attendance.filter((a) => {
      if (fSite && a.siteId !== fSite) return false;
      if (fCarp && a.carpenterId !== fCarp) return false;
      if (fStart && a.date < fStart) return false;
      if (fEnd && a.date > fEnd) return false;
      return true;
    });

    if (filtered.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No attendance records match the selected filters.</div>';
      return;
    }

    const groups = new Map();
    filtered.forEach((a) => {
      const key = `${a.siteId || ''}__${a.carpenterId}`;
      if (!groups.has(key)) {
        groups.set(key, {
          siteName: findSite(a.siteId)?.name || 'Unassigned Site',
          carpName: findCarpenter(a.carpenterId)?.name || 'Deleted Carpenter',
          days: 0,
          fullOtCount: 0,
          halfOtCount: 0,
          otAmount: 0,
          earned: 0
        });
      }
      const g = groups.get(key);
      g.days += a.status === 'P' ? 1 : a.status === 'H' ? 0.5 : 0;
      if (a.otMode === 'full') g.fullOtCount += 1;
      else if (a.otMode === 'half') g.halfOtCount += 1;
      g.otAmount += num(a.overtime);
      g.earned += num(a.earned);
    });

    const list = [...groups.values()].sort((a, b) => a.siteName.localeCompare(b.siteName));
    const totDays = list.reduce((s, r) => s + r.days, 0);
    const totOt = list.reduce((s, r) => s + r.otAmount, 0);
    const totEarned = list.reduce((s, r) => s + r.earned, 0);

    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Client / Site</th>
              <th>Carpenter</th>
              <th>Days Worked</th>
              <th>Full OT</th>
              <th>Half OT</th>
              <th>OT Amount</th>
              <th>Total Earned</th>
            </tr>
          </thead>
          <tbody>
            ${list
              .map(
                (r) => `
              <tr>
                <td><strong>${esc(r.siteName)}</strong></td>
                <td>${esc(r.carpName)}</td>
                <td>${r.days}</td>
                <td>${r.fullOtCount}</td>
                <td>${r.halfOtCount}</td>
                <td>${money(r.otAmount)}</td>
                <td><strong>${money(r.earned)}</strong></td>
              </tr>`
              )
              .join('')}
            <tr style="background:#f8fafc;">
              <td colspan="2"><strong>Grand Total</strong></td>
              <td><strong>${totDays}</strong></td>
              <td colspan="2"></td>
              <td><strong>${money(totOt)}</strong></td>
              <td><strong>${money(totEarned)}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>`;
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

  // --- Invoice Builder (Vinod Billing Software + Extra Work) & Direct PDF ---
  let editingInvoiceId = null;
  let viewedInvoiceId = null;
  let invSqftItems = [{ itemName: '', elevation: '', areas: [{ h: 0, w: 0 }], cutouts: [{ h: 0, w: 0 }], rate: 150 }];
  let invItems = [{ description: '', unit: 'qty', qty: 0, widthMm: 0, heightMm: 0, rate: 0 }];

  function getDocNumberPrefix(docType = 'INVOICE') {
    if (docType === 'QUOTATION') return 'QUOT';
    if (docType === 'PROFORMA INVOICE') return 'PI';
    return 'INV';
  }

  function isDuplicateInvoiceNumber(numStr, excludeId = null) {
    const target = String(numStr || '').trim().toLowerCase();
    if (!target) return false;
    return (state.invoices || []).some(
      (x) => x.id !== excludeId && String(x.invNumber || '').trim().toLowerCase() === target
    );
  }

  function getNextInvoiceNumber(docType = 'INVOICE') {
    const prefix = getDocNumberPrefix(docType);
    const re = new RegExp(`^${prefix}-(\\d+)$`, 'i');
    let maxN = 0;
    (state.invoices || []).forEach((inv) => {
      const m = String(inv.invNumber || '').trim().match(re);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxN) maxN = n;
      }
    });
    let nextN = maxN + 1;
    while (isDuplicateInvoiceNumber(`${prefix}-${String(nextN).padStart(3, '0')}`)) {
      nextN += 1;
    }
    return `${prefix}-${String(nextN).padStart(3, '0')}`;
  }

  function validateInvoiceBeforeSave(inv, { excludeId = null } = {}) {
    const rawClient = $('invClientName') ? $('invClientName').value.trim() : String(inv.clientName || '').trim();
    if (!rawClient) {
      return 'Please enter Client Name before saving the invoice.';
    }
    const hasSqft = (inv.sqftItems || []).some((x) => num(x.sqft) > 0);
    const hasExtra = (inv.items || []).some((x) => num(x.amount) > 0);
    if (!hasSqft && !hasExtra) {
      return 'Cannot save a blank invoice. Enter at least one Sq.ft item (H × W) or Extra Work item (Qty & Rate).';
    }
    if (isDuplicateInvoiceNumber(inv.invNumber, excludeId)) {
      return `Invoice number "${inv.invNumber}" already exists! Please use a unique invoice number.`;
    }
    return null;
  }

  function updateInvoicePreviewBar() {
    const bar = $('invoicePreviewBar');
    if (!bar) return;
    const inv = viewedInvoiceId ? (state.invoices || []).find((x) => x.id === viewedInvoiceId) : null;
    if (!inv) {
      viewedInvoiceId = null;
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }
    bar.style.display = 'flex';
    bar.innerHTML = `
      <div><strong>👁 Viewing: ${esc(inv.invNumber)}</strong> <span style="color:var(--muted);">(${esc(inv.clientName)})</span></div>
      <div class="btn-row" style="gap:6px;">
        <button class="btn btn-secondary btn-sm" data-print-inv="${esc(inv.id)}" type="button">🖨 Print</button>
        <button class="btn btn-success btn-sm" data-pdf-inv="${esc(inv.id)}" type="button">📥 PDF</button>
        <button class="btn btn-success btn-sm" data-wa-inv="${esc(inv.id)}" type="button">💬 WhatsApp</button>
        <button class="btn btn-primary btn-sm" data-share-pdf-inv="${esc(inv.id)}" type="button">📤 Share PDF</button>
        <button class="btn btn-secondary btn-sm" id="closeInvPreviewBarBtn" type="button">✕</button>
      </div>`;
  }

  function resetInvoiceFormToBlank({ sync = true } = {}) {
    editingInvoiceId = null;
    viewedInvoiceId = null;
    state.invoiceDraft = null;
    if ($('invSiteSelect')) $('invSiteSelect').value = '';
    if ($('invClientName')) $('invClientName').value = '';
    if ($('invClientPhone')) $('invClientPhone').value = '';
    if ($('invClientAddress')) $('invClientAddress').value = '';
    if ($('invAdvancePaid')) $('invAdvancePaid').value = '0';
    if ($('invAdvanceDate')) $('invAdvanceDate').value = '';
    if ($('invAdvanceFrom')) $('invAdvanceFrom').value = '';
    if ($('invDiscountPct')) $('invDiscountPct').value = '0';
    if ($('invDate')) $('invDate').value = todayISO();
    const docType = $('invDocType') ? $('invDocType').value : 'INVOICE';
    if ($('invNumber')) $('invNumber').value = getNextInvoiceNumber(docType);
    const defaultRate = $('invSqftRate') ? num($('invSqftRate').value) : 150;
    invSqftItems = [{ itemName: '', elevation: '', areas: [{ h: 0, w: 0 }], cutouts: [{ h: 0, w: 0 }], rate: defaultRate }];
    invItems = [{ description: '', unit: 'qty', qty: 0, widthMm: 0, heightMm: 0, rate: 0 }];
    saveData({ sync });
    updateInvoiceEditBanner();
    updateInvoicePreviewBar();
    renderInvoiceItems();
    renderInvoiceSiteSummary();
  }

  function updateInvoiceEditBanner() {
    const banner = $('invEditBanner');
    const saveBtn = $('invSaveBtn');
    const saveNewBtn = $('invSaveNewBtn');
    const editingInv = editingInvoiceId ? (state.invoices || []).find((x) => x.id === editingInvoiceId) : null;
    if (!editingInv) {
      editingInvoiceId = null;
      if (banner) {
        banner.style.display = 'none';
        banner.innerHTML = '';
      }
      if (saveBtn) saveBtn.textContent = '💾 Save Invoice';
      if (saveNewBtn) saveNewBtn.style.display = 'none';
      return;
    }
    if (banner) {
      banner.style.display = 'flex';
      banner.innerHTML = `
        <span>✏️ <strong>Editing Saved Invoice:</strong> ${esc(editingInv.invNumber)} (${esc(editingInv.clientName)})</span>
        <button id="invCancelEditBtn" type="button" class="btn btn-secondary btn-sm">Cancel Edit</button>
      `;
    }
    if (saveBtn) saveBtn.textContent = `💾 Update Invoice (${editingInv.invNumber})`;
    if (saveNewBtn) saveNewBtn.style.display = 'inline-flex';
  }

  function normalizeAreas(it) {
    if (Array.isArray(it?.areas) && it.areas.length > 0) {
      return it.areas.map((a) => ({ h: num(a.h), w: num(a.w) }));
    }
    return [{ h: num(it?.h), w: num(it?.w) }];
  }

  function normalizeCutouts(it) {
    if (Array.isArray(it?.cutouts) && it.cutouts.length > 0) {
      return it.cutouts.map((c) => ({ h: num(c.h), w: num(c.w) }));
    }
    return [{ h: num(it?.minusH), w: num(it?.minusW) }];
  }

  function computeSqftItemMetrics(it, defaultSqftRate) {
    const areas = normalizeAreas(it);
    const cutouts = normalizeCutouts(it);
    const grossMm = areas.reduce((sum, a) => sum + num(a.h) * num(a.w), 0);
    const minusMm = cutouts.reduce((sum, c) => sum + num(c.h) * num(c.w), 0);
    const netMm = Math.max(0, grossMm - minusMm);
    const sqft = Number((netMm / 92903.04).toFixed(2));
    const rate = it && it.rate !== undefined && it.rate !== null && it.rate !== '' ? num(it.rate) : num(defaultSqftRate);
    const price = sqft * rate;
    return { areas, cutouts, grossMm, minusMm, netMm, sqft, rate, price };
  }

  function computeInvItemMetrics(it) {
    const unit = it.unit || 'qty';
    let effectiveQty = num(it.qty);
    let qtyLabel = `${effectiveQty} Qty`;

    if (unit === 'sqft') {
      qtyLabel = `${effectiveQty} Sq.ft`;
    } else if (unit === 'mm_sqft') {
      const w = num(it.widthMm);
      const h = num(it.heightMm);
      effectiveQty = Number(((w * h) / 92903.04).toFixed(2));
      qtyLabel = `${effectiveQty} Sq.ft (${w}x${h} mm)`;
    } else if (unit === 'mm') {
      qtyLabel = `${effectiveQty} mm`;
    }

    const rate = num(it.rate);
    return {
      unit,
      effectiveQty,
      qtyLabel,
      rate,
      amount: effectiveQty * rate
    };
  }

  function getInvoiceFormValues() {
    const bizName = $('invBizName').value.trim() || 'Vinod Monteiro';
    const bizPhone = $('invBizPhone').value.trim() || '8123612333';
    const invNumber = $('invNumber').value.trim() || `INV-${todayISO().replace(/-/g, '')}-01`;
    const invDate = $('invDate').value || todayISO();
    const clientName = $('invClientName').value.trim() || 'Client';
    const clientPhone = $('invClientPhone').value.trim();
    const clientAddress = $('invClientAddress').value.trim();
    const advancePaid = num($('invAdvancePaid').value);
    const advanceDate = $('invAdvanceDate') ? $('invAdvanceDate').value : '';
    const advanceFrom = $('invAdvanceFrom') ? $('invAdvanceFrom').value.trim() : '';
    const sqftRate = $('invSqftRate') ? num($('invSqftRate').value) : 150;
    const discountPct = $('invDiscountPct') ? num($('invDiscountPct').value) : 0;
    const notes = $('invNotes').value.trim();
    const template = $('invTemplate') ? $('invTemplate').value : 'slate';
    const docType = $('invDocType') ? $('invDocType').value : 'INVOICE';

    const sqftItems = invSqftItems.map((it) => {
      const m = computeSqftItemMetrics(it, sqftRate);
      return {
        itemName: String(it.itemName || '').trim(),
        elevation: String(it.elevation || '').trim(),
        areas: m.areas,
        cutouts: m.cutouts,
        netMm: m.netMm,
        sqft: m.sqft,
        rate: m.rate,
        price: m.price
      };
    });

    const items = invItems.map((it) => {
      const m = computeInvItemMetrics(it);
      return {
        description: String(it.description || '').trim() || 'Work Item',
        unit: m.unit,
        qty: num(it.qty),
        widthMm: num(it.widthMm),
        heightMm: num(it.heightMm),
        effectiveQty: m.effectiveQty,
        qtyLabel: m.qtyLabel,
        rate: m.rate,
        amount: m.amount
      };
    });

    const totalSqft = Number(sqftItems.reduce((s, it) => s + it.sqft, 0).toFixed(2));
    const totalSqftCost = sqftItems.reduce((s, it) => s + it.price, 0);
    const totalExtraCost = items.reduce((s, it) => s + it.amount, 0);
    const billTotal = totalSqftCost + totalExtraCost;
    const discountAmount = billTotal * (discountPct / 100);
    const subtotal = billTotal - discountAmount;
    const balanceDue = subtotal - advancePaid;
    return {
      siteId: $('invSiteSelect') ? $('invSiteSelect').value : '',
      bizName,
      bizPhone,
      invNumber,
      invDate,
      clientName,
      clientPhone,
      clientAddress,
      sqftRate,
      discountPct,
      discountAmount,
      sqftItems,
      totalSqft,
      totalSqftCost,
      totalExtraCost,
      billTotal,
      items,
      subtotal,
      advancePaid,
      advanceDate,
      advanceFrom,
      balanceDue,
      notes,
      template,
      docType
    };
  }

  function formatSavedItemLabel(it) {
    return String(it?.description || '').trim();
  }

  function renderSqftItems() {
    const wrap = $('invSqftItemsWrap');
    if (!wrap) return;
    const sqftRate = $('invSqftRate') ? num($('invSqftRate').value) : 150;
    wrap.innerHTML = `
      <div class="table-wrap">
        <table style="min-width:840px;">
          <thead>
            <tr>
              <th>#</th>
              <th>Item Name</th>
              <th>Elev.</th>
              <th>Areas (H × W mm)</th>
              <th>Area Minus / Cutouts (H × W)</th>
              <th>Sq.ft</th>
              <th>Sq.ft Rate (₹)</th>
              <th>Price</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${invSqftItems
              .map((it, idx) => {
                const m = computeSqftItemMetrics(it, sqftRate);
                const areasHtml = m.areas
                  .map(
                    (a, aIdx) => `
                  <div style="display:flex;align-items:center;gap:4px;margin-bottom:4px;">
                    <input type="number" class="sq-ah" data-area-idx="${aIdx}" min="0" step="1" placeholder="H" value="${esc(a.h || '')}" style="width:68px;min-height:30px;padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px;" />
                    <span>×</span>
                    <input type="number" class="sq-aw" data-area-idx="${aIdx}" min="0" step="1" placeholder="W" value="${esc(a.w || '')}" style="width:68px;min-height:30px;padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px;" />
                    ${
                      m.areas.length > 1
                        ? `<button type="button" class="btn btn-danger btn-sm" data-del-area="${idx}|${aIdx}" style="min-height:26px;padding:2px 6px;">✕</button>`
                        : ''
                    }
                  </div>`
                  )
                  .join('');
                const cutoutsHtml = m.cutouts
                  .map(
                    (c, cIdx) => `
                  <div style="display:flex;align-items:center;gap:4px;margin-bottom:4px;">
                    <input type="number" class="sq-ch" data-cutout-idx="${cIdx}" min="0" step="1" placeholder="H" value="${esc(c.h || '')}" style="width:64px;min-height:30px;padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px;" />
                    <span>×</span>
                    <input type="number" class="sq-cw" data-cutout-idx="${cIdx}" min="0" step="1" placeholder="W" value="${esc(c.w || '')}" style="width:64px;min-height:30px;padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px;" />
                    ${
                      m.cutouts.length > 1
                        ? `<button type="button" class="btn btn-danger btn-sm" data-del-cutout="${idx}|${cIdx}" style="min-height:26px;padding:2px 6px;">✕</button>`
                        : ''
                    }
                  </div>`
                  )
                  .join('');
                return `
              <tr data-sqft-idx="${idx}">
                <td>${idx + 1}</td>
                <td><input type="text" class="sq-name" placeholder="e.g. KITCHEN" value="${esc(it.itemName || '')}" style="min-width:110px;min-height:32px;padding:4px 6px;border:1px solid #cbd5e1;border-radius:6px;" /></td>
                <td><input type="text" class="sq-elev" placeholder="A" value="${esc(it.elevation || '')}" style="width:46px;min-height:32px;padding:4px 6px;border:1px solid #cbd5e1;border-radius:6px;" /></td>
                <td>
                  ${areasHtml}
                  <button type="button" class="btn btn-secondary btn-sm" data-add-area="${idx}" style="min-height:26px;padding:2px 8px;font-size:0.75rem;">+ Area</button>
                </td>
                <td>
                  ${cutoutsHtml}
                  <button type="button" class="btn btn-secondary btn-sm" data-add-cutout="${idx}" style="min-height:26px;padding:2px 8px;font-size:0.75rem;">+ Cutout</button>
                </td>
                <td class="sq-sqft"><strong>${m.sqft}</strong></td>
                <td><input type="number" class="sq-rate" min="0" step="1" placeholder="Rate" value="${esc(m.rate)}" style="width:74px;min-height:32px;padding:4px 6px;border:1px solid #cbd5e1;border-radius:6px;" /></td>
                <td class="sq-price"><strong>${money(m.price)}</strong></td>
                <td><button type="button" class="btn btn-danger btn-sm" data-del-sqft="${idx}">✕</button></td>
              </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderInvoiceItems() {
    renderSqftItems();
    const wrap = $('invItemsWrap');
    if (!wrap) return;
    const savedList = state.savedInvoiceItems || [];
    const savedOpts = ['<option value="">-- Pick Saved Item --</option>']
      .concat(savedList.map((s, sIdx) => `<option value="${sIdx}">${esc(formatSavedItemLabel(s))}</option>`))
      .join('');

    wrap.innerHTML = invItems
      .map((it, idx) => {
        const unit = it.unit || 'qty';
        const m = computeInvItemMetrics(it);
        const sizeInput =
          unit === 'mm_sqft'
            ? `<div class="inv-dim-pair">
                 <input type="number" class="inv-it-wmm" min="0" step="1" placeholder="W (mm)" value="${esc(it.widthMm || '')}" />
                 <input type="number" class="inv-it-hmm" min="0" step="1" placeholder="H (mm)" value="${esc(it.heightMm || '')}" />
               </div>`
            : `<input type="number" class="inv-it-qty" min="0" step="0.01" placeholder="${unit === 'sqft' ? 'Sq.ft' : unit === 'mm' ? 'mm' : 'Qty'}" value="${esc(it.qty)}" />`;

        return `
      <div class="inv-item-row" data-inv-idx="${idx}">
        <span class="inv-row-num">#${idx + 1}</span>
        <div class="inv-desc-col">
          ${savedList.length ? `<select class="inv-it-saved">${savedOpts}</select>` : ''}
          <input type="text" class="inv-it-desc" list="savedItemsDatalist" placeholder="Item / Work description" value="${esc(it.description)}" />
        </div>
        <select class="inv-it-unit">
          <option value="qty" ${unit === 'qty' ? 'selected' : ''}>Qty</option>
          <option value="sqft" ${unit === 'sqft' ? 'selected' : ''}>Sq.ft</option>
          <option value="mm_sqft" ${unit === 'mm_sqft' ? 'selected' : ''}>mm → Sq.ft</option>
          <option value="mm" ${unit === 'mm' ? 'selected' : ''}>mm</option>
        </select>
        ${sizeInput}
        <input type="number" class="inv-it-rate" min="0" step="1" placeholder="Rate (₹)" value="${esc(it.rate)}" />
        <div class="inv-item-amt">${money(m.amount)}</div>
        <button type="button" class="btn btn-danger btn-sm" data-del-inv-item="${idx}">✕</button>
      </div>`;
      })
      .join('');
    renderInvoicePreview();
  }

  function rememberInvoiceItem(it) {
    const desc = String(it?.description || '').trim();
    if (!desc) return false;
    if (!Array.isArray(state.savedInvoiceItems)) state.savedInvoiceItems = [];
    const existing = state.savedInvoiceItems.find(
      (s) => s.description.toLowerCase() === desc.toLowerCase()
    );
    if (existing) {
      existing.description = desc;
    } else {
      state.savedInvoiceItems.push({ description: desc });
    }
    return true;
  }

  function renderSavedItemsCatalog() {
    const list = state.savedInvoiceItems || [];
    const dl = $('savedItemsDatalist');
    if (dl) {
      dl.innerHTML = list
        .map((it) => `<option value="${esc(it.description)}">${esc(formatSavedItemLabel(it))}</option>`)
        .join('');
    }
    const sel = $('invQuickPickItem');
    if (sel) {
      sel.innerHTML = ['<option value="">⚡ Add Saved Item...</option>']
        .concat(list.map((it, idx) => `<option value="${idx}">${esc(formatSavedItemLabel(it))}</option>`))
        .join('');
    }
    const savedOpts = ['<option value="">-- Pick Saved Item --</option>']
      .concat(list.map((s, sIdx) => `<option value="${sIdx}">${esc(formatSavedItemLabel(s))}</option>`))
      .join('');
    document.querySelectorAll('.inv-it-saved').forEach((el) => {
      el.innerHTML = savedOpts;
    });
  }

  function pruneTypingPrefixJunk() {
    const list = state.savedInvoiceItems || [];
    if (list.length < 3) return;
    const sameSpec = (a, b) =>
      (a.unit || 'qty') === (b.unit || 'qty') &&
      num(a.qty) === num(b.qty) &&
      num(a.widthMm) === num(b.widthMm) &&
      num(a.heightMm) === num(b.heightMm) &&
      num(a.rate) === num(b.rate);

    state.savedInvoiceItems = list.filter((item) => {
      const d = item.description.toLowerCase();
      // Only prune if there is a longer item with the exact same spec that starts with d + next char
      // AND there is also a 1-char-longer intermediate prefix (characteristic of keystroke-by-keystroke saving)
      const hasStep = list.some(
        (other) =>
          other !== item &&
          sameSpec(item, other) &&
          other.description.length === item.description.length + 1 &&
          other.description.toLowerCase().startsWith(d)
      );
      const hasLonger = list.some(
        (other) =>
          other !== item &&
          sameSpec(item, other) &&
          other.description.length >= item.description.length + 2 &&
          other.description.toLowerCase().startsWith(d)
      );
      return !(hasStep && hasLonger);
    });
  }

  function renderSavedItemsModal() {
    const wrap = $('savedItemsModalList');
    if (!wrap) return;
    const list = state.savedInvoiceItems || [];
    if (list.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No saved descriptions yet. Type an item / work description on an invoice and it will appear here automatically.</div>';
      return;
    }
    wrap.innerHTML = list
      .map(
        (it, idx) => `
        <div class="card" style="padding:12px;margin-bottom:10px;" data-sv-idx="${idx}">
          <div class="form-group" style="margin-bottom:8px;">
            <label>Item / Work Description</label>
            <input type="text" class="sv-desc" value="${esc(it.description)}" />
          </div>
          <div class="btn-row" style="justify-content:flex-end;">
            <button type="button" class="btn btn-primary btn-sm" data-save-sv="${idx}">Save</button>
            <button type="button" class="btn btn-danger btn-sm" data-del-sv="${idx}">Delete</button>
          </div>
        </div>`
      )
      .join('');
  }

  function saveInvoiceDraft({ sync = false } = {}) {
    if (!$('invBizName')) return;
    state.invoiceDraft = {
      bizName: $('invBizName').value,
      bizPhone: $('invBizPhone').value,
      invNumber: $('invNumber').value,
      invDate: $('invDate').value,
      template: $('invTemplate') ? $('invTemplate').value : 'slate',
      docType: $('invDocType') ? $('invDocType').value : 'INVOICE',
      siteId: $('invSiteSelect') ? $('invSiteSelect').value : '',
      clientName: $('invClientName').value,
      clientPhone: $('invClientPhone').value,
      clientAddress: $('invClientAddress').value,
      advancePaid: $('invAdvancePaid').value,
      advanceDate: $('invAdvanceDate') ? $('invAdvanceDate').value : '',
      advanceFrom: $('invAdvanceFrom') ? $('invAdvanceFrom').value : '',
      sqftRate: $('invSqftRate') ? $('invSqftRate').value : '150',
      discountPct: $('invDiscountPct') ? $('invDiscountPct').value : '0',
      notes: $('invNotes').value,
      sqftItems: invSqftItems.map((it) => ({ ...it, areas: normalizeAreas(it), cutouts: normalizeCutouts(it) })),
      items: invItems.map((it) => ({ ...it }))
    };
    saveData({ sync });
  }

  function restoreInvoiceDraft() {
    const d = state.invoiceDraft;
    if (!d || !$('invBizName')) return;
    if (d.bizName !== undefined) $('invBizName').value = d.bizName;
    if (d.bizPhone !== undefined) $('invBizPhone').value = d.bizPhone;
    if (d.invNumber !== undefined) $('invNumber').value = d.invNumber;
    if (d.invDate !== undefined) $('invDate').value = d.invDate;
    if (d.template && $('invTemplate')) $('invTemplate').value = d.template;
    if (d.docType && $('invDocType')) $('invDocType').value = d.docType;
    if (d.clientName !== undefined) $('invClientName').value = d.clientName;
    if (d.clientPhone !== undefined) $('invClientPhone').value = d.clientPhone;
    if (d.clientAddress !== undefined) $('invClientAddress').value = d.clientAddress;
    if (d.advancePaid !== undefined) $('invAdvancePaid').value = d.advancePaid;
    if (d.advanceDate !== undefined && $('invAdvanceDate')) $('invAdvanceDate').value = d.advanceDate;
    if (d.advanceFrom !== undefined && $('invAdvanceFrom')) $('invAdvanceFrom').value = d.advanceFrom;
    if (d.sqftRate !== undefined && $('invSqftRate')) $('invSqftRate').value = d.sqftRate;
    if (d.discountPct !== undefined && $('invDiscountPct')) $('invDiscountPct').value = d.discountPct;
    if (d.notes !== undefined) $('invNotes').value = d.notes;
    if (Array.isArray(d.sqftItems) && d.sqftItems.length > 0) {
      invSqftItems = d.sqftItems.map((it) => ({
        itemName: it.itemName || '',
        elevation: it.elevation || '',
        areas: normalizeAreas(it),
        cutouts: normalizeCutouts(it),
        rate: it.rate !== undefined && it.rate !== null ? num(it.rate) : num(d.sqftRate ?? 150)
      }));
    }
    if (Array.isArray(d.items) && d.items.length > 0) {
      invItems = d.items.map((it) => ({
        description: it.description || '',
        unit: it.unit || 'qty',
        qty: num(it.qty),
        widthMm: num(it.widthMm),
        heightMm: num(it.heightMm),
        rate: num(it.rate)
      }));
    }
  }

  function renderInvoicePreview(overrideInv = null) {
    const body = $('invoicePreviewBody');
    const card = $('invoicePreviewCard');
    const inv = overrideInv || getInvoiceFormValues();

    if ($('invLiveTotalsBar')) {
      $('invLiveTotalsBar').innerHTML = `
        <div class="inv-tot-box"><span>Total Sq.ft</span><strong>${inv.totalSqft.toFixed(2)} Sq.ft</strong></div>
        <div class="inv-tot-box"><span>Sq.ft Cost</span><strong>${money(inv.totalSqftCost)}</strong></div>
        <div class="inv-tot-box"><span>Extra Work</span><strong>${money(inv.totalExtraCost)}</strong></div>
        <div class="inv-tot-box"><span>Net Bill${inv.discountPct > 0 ? ` (-${inv.discountPct}%)` : ''}</span><strong>${money(inv.subtotal)}</strong></div>
        <div class="inv-tot-box"><span>Advance</span><strong>${money(inv.advancePaid)}</strong></div>
        <div class="inv-tot-box highlight"><span>Balance Due</span><strong>${money(inv.balanceDue)}</strong></div>
      `;
    }

    if (!body) return;
    if (card) {
      card.className = `card invoice-sheet inv-tpl-${inv.template || 'slate'}`;
    }

    body.innerHTML = `
      <div class="inv-head">
        <div class="inv-biz-wrap">
          <div class="inv-biz-badge" style="padding:0;overflow:hidden;background:transparent;border:none;"><img src="./images/vm-logo.png" alt="VM Carpentry &amp; Interiors" class="inv-logo-img" /></div>
          <div>
            <h2 class="inv-biz-title">${esc(inv.bizName)}</h2>
            <p class="inv-biz-sub">VM Carpentry &amp; Interiors • Mobile: ${esc(inv.bizPhone)}</p>
          </div>
        </div>
        <div class="inv-meta">
          <div class="inv-meta-title">${esc(inv.docType || 'INVOICE')}</div>
          <div><strong>${inv.docType === 'QUOTATION' ? 'Quotation #' : inv.docType === 'PROFORMA INVOICE' ? 'Proforma #' : 'Invoice #'}:</strong> ${esc(inv.invNumber)}</div>
          <div><strong>Date:</strong> ${esc(fmtDate(inv.invDate))}</div>
        </div>
      </div>

      <div class="inv-info-grid">
        <div class="inv-billto">
          <div class="inv-billto-label">Bill To</div>
          <strong>${esc(inv.clientName)}</strong>
          ${inv.clientPhone ? `<br>Mobile: ${esc(inv.clientPhone)}` : ''}
          ${inv.clientAddress ? `<br>Site / Address: ${esc(inv.clientAddress)}` : ''}
        </div>
        <div class="inv-billto">
          <div class="inv-billto-label">Issued By</div>
          <strong>${esc(inv.bizName)}</strong>
          <br>Mobile: ${esc(inv.bizPhone)}
          <br>Work Type: Carpentry &amp; Custom Woodwork
        </div>
      </div>

      ${
        inv.sqftItems && inv.sqftItems.some((x) => x.sqft > 0 || x.itemName)
          ? `<div class="table-wrap" style="margin-bottom:12px;">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Sq.ft Item (Elevation)</th>
                    <th>Size (mm)</th>
                    <th>Sq.ft</th>
                    <th>Rate</th>
                    <th style="text-align:right;">Price</th>
                  </tr>
                </thead>
                <tbody>
                  ${inv.sqftItems
                    .filter((x) => x.sqft > 0 || x.itemName)
                    .map((it, i) => {
                      const areas = normalizeAreas(it).filter((a) => num(a.h) > 0 || num(a.w) > 0);
                      const areaLabel = areas.length ? areas.map((a) => `${a.h}×${a.w}`).join(' + ') : '0×0';
                      const cuts = (it.cutouts || []).filter((c) => num(c.h) > 0 && num(c.w) > 0);
                      const cutLabel = cuts.length ? ` <small style="color:var(--muted)">(-${cuts.map((c) => `${c.h}×${c.w}`).join(', ')})</small>` : '';
                      const rowRate = it.rate !== undefined && it.rate !== null ? num(it.rate) : num(inv.sqftRate);
                      return `
                    <tr>
                      <td>${i + 1}</td>
                      <td><strong>${esc(it.itemName || 'Item')}</strong>${it.elevation ? ` (${esc(it.elevation)})` : ''}</td>
                      <td>${areaLabel}${cutLabel}</td>
                      <td>${it.sqft}</td>
                      <td>${money(rowRate)}</td>
                      <td style="text-align:right;"><strong>${money(it.price)}</strong></td>
                    </tr>`;
                    })
                    .join('')}
                  <tr style="background:#f8fafc;">
                    <td colspan="3"><strong>Sq.ft Items Total</strong></td>
                    <td><strong>${inv.totalSqft.toFixed(2)}</strong></td>
                    <td></td>
                    <td style="text-align:right;"><strong>${money(inv.totalSqftCost)}</strong></td>
                  </tr>
                </tbody>
              </table>
            </div>`
          : ''
      }

      ${
        inv.items.some((x) => x.amount > 0 || x.description !== 'Carpentry Work / Labor')
          ? `<div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Extra Work / Item</th>
                    <th>Qty</th>
                    <th>Rate</th>
                    <th style="text-align:right;">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  ${inv.items
                    .filter((x) => x.amount > 0 || x.description !== 'Carpentry Work / Labor')
                    .map(
                      (it, i) => `
                    <tr>
                      <td>${i + 1}</td>
                      <td>${esc(it.description)}</td>
                      <td>${esc(it.qtyLabel || it.qty)}</td>
                      <td>${money(it.rate)}</td>
                      <td style="text-align:right;"><strong>${money(it.amount)}</strong></td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : ''
      }

      <div class="inv-totals">
        <div class="inv-total-line"><span>Bill Total</span><span>${money(inv.billTotal)}</span></div>
        ${inv.discountPct > 0 ? `<div class="inv-total-line"><span>Discount (${inv.discountPct}%)</span><span>-${money(inv.discountAmount)}</span></div>` : ''}
        <div class="inv-total-line"><span>Net Bill</span><span>${money(inv.subtotal)}</span></div>
        <div class="inv-total-line"><span>Less: Advance / Paid${inv.advanceDate || inv.advanceFrom ? ` (${[inv.advanceDate ? fmtDate(inv.advanceDate) : '', inv.advanceFrom ? `From: ${esc(inv.advanceFrom)}` : ''].filter(Boolean).join(' • ')})` : ''}</span><span>${money(inv.advancePaid)}</span></div>
        <div class="inv-total-line grand"><span>Balance Due</span><span>${money(inv.balanceDue)}</span></div>
      </div>

      <div class="inv-footer-row">
        <div class="inv-notes">${inv.notes ? `<strong>Notes:</strong> ${esc(inv.notes)}` : ''}</div>
        <div class="inv-sign">
          <div class="inv-sign-line"></div>
          <div><strong>For ${esc(inv.bizName)}</strong></div>
          <div style="font-size:0.78rem;color:var(--muted);">Authorized Signature</div>
        </div>
      </div>
    `;
  }

  const isActualInvoice = (inv) => !inv?.docType || inv.docType === 'INVOICE';

  function getSiteInvoiceStats(site) {
    const siteNameLower = (site.name || '').trim().toLowerCase();
    const siteInvs = (state.invoices || []).filter(
      (inv) =>
        isActualInvoice(inv) &&
        ((inv.siteId && inv.siteId === site.id) ||
          (!inv.siteId && (inv.clientName || '').trim().toLowerCase() === siteNameLower))
    );
    const totalBill = siteInvs.reduce((s, inv) => s + num(inv.subtotal), 0);
    const invAdvanceSum = siteInvs.reduce((s, inv) => s + num(inv.advancePaid), 0);
    const clientAdvSum = state.clientAdvances
      .filter((ca) => ca.siteId === site.id)
      .reduce((s, ca) => s + num(ca.amount), 0);
    const advanceReceived = Math.max(clientAdvSum, invAdvanceSum);
    const balance = totalBill - advanceReceived;
    return { site, invoiceCount: siteInvs.length, totalBill, advanceReceived, balance };
  }

  function renderInvoiceSiteSummary() {
    const statsBar = $('invSelectedSiteStats');
    const selectedId = $('invSiteSelect') ? $('invSiteSelect').value : '';
    if (statsBar) {
      const selSite = findSite(selectedId);
      if (selSite) {
        const st = getSiteInvoiceStats(selSite);
        statsBar.innerHTML = `
          <span class="meter-pill ot">🧾 Invoices: ${st.invoiceCount}</span>
          <span class="meter-pill p">Total Bill: ${money(st.totalBill)}</span>
          <span class="meter-pill h">Advance Received: ${money(st.advanceReceived)}</span>
          <span class="meter-pill ${st.balance > 0 ? 'a' : 'p'}">Site Balance: ${money(st.balance)}</span>
        `;
      } else {
        statsBar.innerHTML = '';
      }
    }

    const wrap = $('invSiteSummaryWrap');
    if (!wrap) return;
    if (state.sites.length === 0 && (!state.invoices || state.invoices.length === 0)) {
      wrap.innerHTML = '<div class="empty-state">Add clients/sites or save invoices to see site-wise bill, advance &amp; balance totals.</div>';
      return;
    }

    const rows = state.sites.map((s) => getSiteInvoiceStats(s));
    const totBills = rows.reduce((s, r) => s + r.totalBill, 0);
    const totAdv = rows.reduce((s, r) => s + r.advanceReceived, 0);
    const totBal = rows.reduce((s, r) => s + r.balance, 0);

    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Client / Site</th>
              <th>Invoices</th>
              <th>Total Bill</th>
              <th>Advance Received</th>
              <th>Balance</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r) => `
              <tr>
                <td><button type="button" class="name-link" data-open-site="${esc(r.site.id)}">${esc(r.site.name)}</button></td>
                <td>${r.invoiceCount}</td>
                <td>${money(r.totalBill)}</td>
                <td>${money(r.advanceReceived)}</td>
                <td class="${r.balance <= 0 ? 'text-pos' : 'text-neg'}">${money(r.balance)}</td>
              </tr>`
              )
              .join('')}
            <tr style="background:#f8fafc;">
              <td><strong>Grand Total</strong></td>
              <td><strong>${rows.reduce((s, r) => s + r.invoiceCount, 0)}</strong></td>
              <td><strong>${money(totBills)}</strong></td>
              <td><strong>${money(totAdv)}</strong></td>
              <td class="${totBal <= 0 ? 'text-pos' : 'text-neg'}"><strong>${money(totBal)}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>`;
  }

  function renderSavedInvoices() {
    renderInvoiceSiteSummary();
    updateInvoiceEditBanner();
    const wrap = $('savedInvoicesWrap');
    const clientSummaryWrap = $('clientWiseInvoicesSummary');
    const clientFilterEl = $('invHistoryClientFilter');
    const docFilterEl = $('invHistoryDocFilter');
    if (!wrap) return;

    const allInvoices = state.invoices || [];
    const clientNames = Array.from(
      new Set(allInvoices.map((inv) => String(inv.clientName || 'Client').trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));
    if (clientFilterEl) {
      const prevClient = clientFilterEl.value;
      clientFilterEl.innerHTML = ['<option value="">All Clients</option>']
        .concat(clientNames.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`))
        .join('');
      if (clientNames.includes(prevClient)) clientFilterEl.value = prevClient;
    }

    if (allInvoices.length === 0) {
      if (clientSummaryWrap) clientSummaryWrap.innerHTML = '';
      wrap.innerHTML = '<div class="empty-state">No invoices saved yet.</div>';
      return;
    }

    if (clientSummaryWrap) {
      const byClient = new Map();
      allInvoices.forEach((inv) => {
        const name = String(inv.clientName || 'Client').trim() || 'Client';
        const key = name.toLowerCase();
        if (!byClient.has(key)) {
          byClient.set(key, { name, invCount: 0, quotCount: 0, profCount: 0, totalBill: 0, advance: 0, balance: 0 });
        }
        const entry = byClient.get(key);
        if (inv.docType === 'QUOTATION') entry.quotCount += 1;
        else if (inv.docType === 'PROFORMA INVOICE') entry.profCount += 1;
        else {
          entry.invCount += 1;
          entry.totalBill += num(inv.subtotal);
          entry.advance += num(inv.advancePaid);
          entry.balance += num(inv.balanceDue);
        }
      });
      const clientRows = Array.from(byClient.values()).sort((a, b) => b.totalBill - a.totalBill || a.name.localeCompare(b.name));
      clientSummaryWrap.innerHTML = `
        <h3 style="margin:0 0 8px;font-size:0.95rem;color:var(--primary-dark);">👤 Client-Wise Generated Invoices Summary</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Client</th>
                <th>Generated Docs</th>
                <th>Total Invoiced</th>
                <th>Advance Paid</th>
                <th>Balance Due</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${clientRows
                .map((c) => {
                  const counts = [
                    c.invCount ? `${c.invCount} Invoice${c.invCount > 1 ? 's' : ''}` : '',
                    c.quotCount ? `${c.quotCount} Quot` : '',
                    c.profCount ? `${c.profCount} Proforma` : ''
                  ].filter(Boolean).join(' • ');
                  return `
                <tr>
                  <td><strong>${esc(c.name)}</strong></td>
                  <td>${esc(counts || '0')}</td>
                  <td>${money(c.totalBill)}</td>
                  <td>${money(c.advance)}</td>
                  <td class="${c.balance <= 0 ? 'text-pos' : 'text-neg'}"><strong>${money(c.balance)}</strong></td>
                  <td><button type="button" class="btn btn-secondary btn-sm" data-filter-inv-client="${esc(c.name)}">View Invoices</button></td>
                </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>`;
    }

    const selClient = clientFilterEl ? clientFilterEl.value : '';
    const selDoc = docFilterEl ? docFilterEl.value : '';
    const sorted = [...allInvoices]
      .filter((inv) => (!selClient || String(inv.clientName || 'Client').trim().toLowerCase() === selClient.toLowerCase()))
      .filter((inv) => (!selDoc || (inv.docType || 'INVOICE') === selDoc))
      .sort((a, b) => (b.invDate || '').localeCompare(a.invDate || ''));

    if (sorted.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No invoices match the selected client/type filter.</div>';
      return;
    }

    const actualInvs = sorted.filter(isActualInvoice);
    const allSub = actualInvs.reduce((s, inv) => s + num(inv.subtotal), 0);
    const allAdv = actualInvs.reduce((s, inv) => s + num(inv.advancePaid), 0);
    const allBal = actualInvs.reduce((s, inv) => s + num(inv.balanceDue), 0);
    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Invoice #</th>
              <th>Date</th>
              <th>Client</th>
              <th>Items</th>
              <th>Total Bill</th>
              <th>Advance</th>
              <th>Balance Due</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${sorted
              .map((inv) => {
                const sqCnt = (inv.sqftItems || []).filter((x) => num(x.sqft) > 0 || x.itemName).length;
                const exCnt = (inv.items || []).filter((x) => num(x.amount) > 0 || x.description !== 'Carpentry Work / Labor').length;
                return `
              <tr>
                <td><strong>${esc(inv.invNumber)}</strong> <span class="badge ${inv.docType === 'QUOTATION' ? 'badge-h' : 'badge-p'}" style="font-size:0.7rem;">${esc(inv.docType === 'PROFORMA INVOICE' ? 'Proforma' : inv.docType === 'QUOTATION' ? 'Quotation' : 'Invoice')}</span></td>
                <td>${esc(fmtDate(inv.invDate))}</td>
                <td>${esc(inv.clientName)}</td>
                <td><small>${sqCnt} Sq.ft, ${exCnt} Extra</small></td>
                <td>${money(inv.subtotal)}</td>
                <td>${money(inv.advancePaid)}</td>
                <td class="${num(inv.balanceDue) <= 0 ? 'text-pos' : 'text-neg'}"><strong>${money(inv.balanceDue)}</strong></td>
                <td>
                  <div class="inv-action-group">
                    <button class="btn btn-secondary btn-sm" data-view-inv="${esc(inv.id)}" type="button">👁 View</button>
                    <button class="btn btn-primary btn-sm" data-load-inv="${esc(inv.id)}" type="button">✏️ Edit</button>
                    <button class="btn btn-secondary btn-sm" data-more-inv="${esc(inv.id)}" type="button">⋯ More</button>
                  </div>
                </td>
              </tr>`;
              })
              .join('')}
            <tr style="background:#f8fafc;">
              <td colspan="4"><strong>Grand Total (${actualInvs.length} Invoices — Quotations &amp; Proforma excluded)</strong></td>
              <td><strong>${money(allSub)}</strong></td>
              <td><strong>${money(allAdv)}</strong></td>
              <td class="${allBal <= 0 ? 'text-pos' : 'text-neg'}"><strong>${money(allBal)}</strong></td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>`;
  }

  const vmLogoPdfInfo = { bytes: null, w: 0, h: 0 };

  function parseJpegDimensions(u8) {
    if (!u8 || u8.length < 4 || u8[0] !== 0xff || u8[1] !== 0xd8) return null;
    let i = 2;
    while (i + 3 < u8.length) {
      if (u8[i] !== 0xff) { i += 1; continue; }
      const marker = u8[i + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const segLen = (u8[i + 2] << 8) | u8[i + 3];
      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && i + 8 < u8.length) {
        return { h: (u8[i + 5] << 8) | u8[i + 6], w: (u8[i + 7] << 8) | u8[i + 8] };
      }
      if (segLen < 2) break;
      i += 2 + segLen;
    }
    return null;
  }

  async function preloadVmLogoForPdf() {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = './images/vm-logo.png';
      });
      const size = 256;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, 0, 0, size, size);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const b64 = dataUrl.split(',')[1];
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const dims = parseJpegDimensions(u8);
      if (dims && dims.w > 0 && dims.h > 0) {
        vmLogoPdfInfo.bytes = u8;
        vmLogoPdfInfo.w = dims.w;
        vmLogoPdfInfo.h = dims.h;
      }
    } catch (_) {
      // Fallback gracefully without logo if load fails
    }
  }

  function buildInvoicePdfBytes(inv) {
    const pdfEsc = (s) =>
      String(s ?? '')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');
    const rs = (v) =>
      'Rs. ' + num(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const lines = [];
    const tpl = inv.template || 'slate';
    const theme =
      tpl === 'blue'
        ? { accent: '0.15 0.39 0.92', tint: '0.94 0.96 1.0', heading: '0.12 0.25 0.69' }
        : tpl === 'sandstone'
          ? { accent: '0.47 0.33 0.17', tint: '0.97 0.95 0.93', heading: '0.36 0.25 0.12' }
          : { accent: '0.12 0.23 0.37', tint: '0.95 0.96 0.98', heading: '0.12 0.23 0.37' };

    const rectFill = (x, y, w, h, rgb) => {
      lines.push(`q ${rgb} rg ${x} ${y} ${w} ${h} re f Q`);
    };
    const textAt = (x, y, size, font, txt, rgb = '0.12 0.16 0.23') => {
      lines.push(`BT /${font} ${size} Tf ${rgb} rg ${x} ${y} Td (${pdfEsc(txt)}) Tj ET`);
    };
    const hLine = (x1, x2, y) => {
      lines.push(`0.85 0.88 0.92 RG ${x1} ${y} m ${x2} ${y} l S`);
    };

    // Subtle top accent bar & clean white corporate header
    rectFill(35, 804, 525, 4, theme.accent);
    const hasLogo = Boolean(vmLogoPdfInfo.bytes && vmLogoPdfInfo.w > 0 && vmLogoPdfInfo.h > 0);
    if (hasLogo) {
      lines.push('q 44 0 0 44 45 748 cm /Im1 Do Q');
    }
    const brandX = hasLogo ? 98 : 45;
    textAt(brandX, 774, 20, 'F2', inv.bizName, '0.06 0.09 0.16');
    textAt(brandX, 756, 10, 'F1', `VM Carpentry & Interiors | Mobile: ${inv.bizPhone}`, '0.35 0.42 0.50');
    const docTitle = inv.docType || 'INVOICE';
    const docX = docTitle === 'PROFORMA INVOICE' ? 392 : 435;
    const docSize = docTitle === 'PROFORMA INVOICE' ? 14 : 17;
    textAt(docX, 774, docSize, 'F2', docTitle, theme.heading);
    textAt(435, 758, 9, 'F1', `No: ${inv.invNumber}`, '0.25 0.32 0.40');
    textAt(450, 745, 9, 'F1', `Date: ${fmtDate(inv.invDate)}`, '0.25 0.32 0.40');
    hLine(45, 550, 734);

    let y = 712;
    rectFill(45, y - 34, 505, 44, theme.tint);
    textAt(54, y - 2, 8, 'F2', 'BILL TO', '0.42 0.48 0.55');
    textAt(54, y - 16, 11, 'F2', inv.clientName);
    const billMeta = [inv.clientPhone ? `Ph: ${inv.clientPhone}` : '', inv.clientAddress || ''].filter(Boolean).join(' | ');
    if (billMeta) {
      textAt(54, y - 28, 9, 'F1', billMeta.slice(0, 78), '0.30 0.36 0.44');
    }

    y -= 58;
    rectFill(45, y - 6, 505, 22, theme.tint);
    textAt(52, y + 1, 9, 'F2', 'Description', theme.heading);
    textAt(255, y + 1, 9, 'F2', 'Size / Qty', theme.heading);
    textAt(395, y + 1, 9, 'F2', 'Rate', theme.heading);
    textAt(475, y + 1, 9, 'F2', 'Amount', theme.heading);
    hLine(45, 550, y - 6);
    y -= 24;

    const activeSqft = (inv.sqftItems || []).filter((x) => x.sqft > 0 || x.itemName);
    activeSqft.forEach((it, idx) => {
      if (y < 130) return;
      const lbl = `${it.itemName || 'Item'}${it.elevation ? ` (${it.elevation})` : ''}`;
      const areas = normalizeAreas(it).filter((a) => num(a.h) > 0 || num(a.w) > 0);
      const areaTxt = areas.length ? areas.map((a) => `${a.h}x${a.w}`).join('+') : '0x0';
      const sizeTxt = `${it.sqft} Sqft (${areaTxt})`;
      const rowRate = it.rate !== undefined && it.rate !== null ? num(it.rate) : num(inv.sqftRate);
      textAt(52, y, 9.5, 'F1', `${idx + 1}. ${lbl.slice(0, 32)}`);
      textAt(255, y, 8.5, 'F1', sizeTxt.slice(0, 26));
      textAt(395, y, 9.5, 'F1', rs(rowRate));
      textAt(475, y, 9.5, 'F2', rs(it.price));
      hLine(45, 550, y - 6);
      y -= 19;
    });

    const activeExtra = (inv.items || []).filter((x) => x.amount > 0 || x.description !== 'Carpentry Work / Labor');
    activeExtra.forEach((it, idx) => {
      if (y < 130) return;
      textAt(52, y, 9.5, 'F1', `${activeSqft.length + idx + 1}. ${it.description.slice(0, 32)}`);
      textAt(255, y, 8.5, 'F1', String(it.qtyLabel || it.qty).slice(0, 26));
      textAt(395, y, 9.5, 'F1', rs(it.rate));
      textAt(475, y, 9.5, 'F2', rs(it.amount));
      hLine(45, 550, y - 6);
      y -= 19;
    });

    y -= 10;
    if (inv.discountPct > 0) {
      textAt(355, y, 9.5, 'F1', 'Bill Total:');
      textAt(475, y, 9.5, 'F1', rs(inv.billTotal));
      y -= 15;
      textAt(355, y, 9.5, 'F1', `Discount (${inv.discountPct}%):`);
      textAt(475, y, 9.5, 'F1', '-' + rs(inv.discountAmount));
      y -= 15;
    }
    textAt(355, y, 10, 'F1', 'Net Total:');
    textAt(475, y, 10, 'F1', rs(inv.subtotal));
    y -= 16;
    textAt(355, y, 10, 'F1', 'Less Advance:');
    textAt(475, y, 10, 'F1', rs(inv.advancePaid));
    if (inv.advanceDate || inv.advanceFrom) {
      y -= 13;
      const advMeta = [inv.advanceDate ? fmtDate(inv.advanceDate) : '', inv.advanceFrom ? `From: ${inv.advanceFrom}` : ''].filter(Boolean).join(', ');
      textAt(355, y, 8, 'F1', `(${advMeta.slice(0, 34)})`, '0.35 0.42 0.50');
    }
    y -= 26;
    rectFill(345, y - 6, 205, 24, theme.tint);
    textAt(355, y + 2, 11, 'F2', 'Balance Due:', theme.heading);
    textAt(475, y + 2, 11, 'F2', rs(inv.balanceDue), theme.heading);

    if (inv.notes) {
      y -= 32;
      textAt(45, y, 9, 'F1', `Notes: ${inv.notes.slice(0, 75)}`, '0.35 0.42 0.50');
    }
    hLine(420, 545, 86);
    textAt(420, 72, 10, 'F2', `For ${inv.bizName}`);

    const stream = lines.join('\n');
    const enc = new TextEncoder();
    const hasImg = Boolean(vmLogoPdfInfo.bytes && vmLogoPdfInfo.w > 0 && vmLogoPdfInfo.h > 0);
    const xobjRes = hasImg ? ' /XObject << /Im1 7 0 R >>' : '';
    const textObjs = [
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
      `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >>${xobjRes} >> /Contents 6 0 R >> endobj\n`,
      '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
      '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n',
      `6 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`
    ];

    const parts = [enc.encode('%PDF-1.4\n')];
    let bytePos = parts[0].length;
    const offsets = [0];
    textObjs.forEach((o) => {
      offsets.push(bytePos);
      const b = enc.encode(o);
      parts.push(b);
      bytePos += b.length;
    });
    if (hasImg) {
      offsets.push(bytePos);
      const imgHead = enc.encode(
        `7 0 obj << /Type /XObject /Subtype /Image /Width ${vmLogoPdfInfo.w} /Height ${vmLogoPdfInfo.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${vmLogoPdfInfo.bytes.length} >> stream\n`
      );
      const imgTail = enc.encode('\nendstream endobj\n');
      parts.push(imgHead, vmLogoPdfInfo.bytes, imgTail);
      bytePos += imgHead.length + vmLogoPdfInfo.bytes.length + imgTail.length;
    }
    const objCount = textObjs.length + (hasImg ? 1 : 0);
    const xrefPos = bytePos;
    let xref = `xref\n0 ${objCount + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objCount; i++) {
      xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    }
    xref += `trailer << /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
    parts.push(enc.encode(xref));
    return new Blob(parts, { type: 'application/pdf' });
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
    renderInvoiceItems();
    renderSavedItemsCatalog();
    renderSavedInvoices();
    renderSavedMaterialsCatalog();
    renderMaterials();
    renderDesignSketches();
    renderCloudFields();
  }

  // --- Event Listeners ---
  function bindEvents() {
    // Glass Sidebar Collapse, Live Search & Night Mode
    const appShell = document.querySelector('.app-shell');
    if ($('sidebarCollapseBtn') && appShell) {
      $('sidebarCollapseBtn').addEventListener('click', () => {
        const collapsed = appShell.classList.toggle('sidebar-collapsed');
        try { localStorage.setItem('carpenter_sidebar_collapsed', collapsed ? '1' : '0'); } catch (_) {}
      });
    }
    if ($('sidebarSearchInput')) {
      $('sidebarSearchInput').addEventListener('input', () => {
        const q = $('sidebarSearchInput').value.trim().toLowerCase();
        document.querySelectorAll('.nav-accordion-group').forEach((grp) => {
          let anyMatch = false;
          grp.querySelectorAll('.tab-btn').forEach((btn) => {
            const txt = (btn.textContent || '').toLowerCase();
            const show = !q || txt.includes(q);
            btn.style.display = show ? '' : 'none';
            if (show) anyMatch = true;
          });
          grp.style.display = anyMatch ? '' : 'none';
          if (q && anyMatch) grp.classList.add('open');
        });
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
          e.preventDefault();
          if (appShell) appShell.classList.remove('sidebar-collapsed');
          $('sidebarSearchInput').focus();
        }
      });
    }
    if ($('nightModeToggle')) {
      $('nightModeToggle').addEventListener('click', () => {
        const isNight = document.body.classList.toggle('night-mode');
        $('nightModeToggle').setAttribute('aria-pressed', isNight ? 'true' : 'false');
        try { localStorage.setItem('carpenter_night_mode', isNight ? '1' : '0'); } catch (_) {}
      });
    }

    // Sidebar Accordion & Tabs
    document.querySelectorAll('.nav-group-toggle').forEach((toggle) => {
      toggle.addEventListener('click', () => {
        const grp = toggle.closest('.nav-accordion-group');
        if (!grp) return;
        const isOpen = grp.classList.toggle('open');
        toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      });
    });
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

    // Edit & Delete Carpenter
    $('carpentersTableWrap').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-carp]');
      if (editBtn) {
        const c = findCarpenter(editBtn.dataset.editCarp);
        if (!c) return;
        $('ecId').value = c.id;
        $('ecName').value = c.name || '';
        $('ecPhone').value = c.phone || '';
        $('ecRate').value = String(c.dailyRate ?? 0);
        $('ecAdvance').value = String(c.startingAdvance ?? 0);
        $('editCarpenterModal').classList.add('open');
        $('ecName').focus();
        return;
      }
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

    $('cancelEditCarpBtn').addEventListener('click', () => {
      $('editCarpenterModal').classList.remove('open');
    });
    $('editCarpenterModal').addEventListener('click', (e) => {
      if (e.target === $('editCarpenterModal')) $('editCarpenterModal').classList.remove('open');
    });
    $('editCarpenterForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const id = $('ecId').value;
      const c = findCarpenter(id);
      if (!c) return;
      c.name = $('ecName').value.trim();
      c.phone = $('ecPhone').value.trim();
      c.dailyRate = num($('ecRate').value);
      c.startingAdvance = num($('ecAdvance').value);
      $('editCarpenterModal').classList.remove('open');
      saveData();
      renderAll();
      showToast('Carpenter updated.');
    });

    // Work Date change -> load saved entries if any + lock status
    $('attDate').addEventListener('change', () => {
      const d = $('attDate').value || todayISO();
      loadDraftFromDate(d);
      renderAttendanceEntry();
    });

    if ($('unlockAttendanceBtn')) {
      $('unlockAttendanceBtn').addEventListener('click', () => {
        const d = $('attDate').value || todayISO();
        if (!state.lockedDates) state.lockedDates = {};
        delete state.lockedDates[d];
        saveData();
        renderAll();
        showToast('Attendance unlocked for ' + d);
      });
    }

    // Batch Site selection
    $('attBatchSite').addEventListener('change', () => {
      const siteId = $('attBatchSite').value;
      state.lastBatchSite = siteId;
      state.carpenters.forEach((c) => {
        if (!attDraft[c.id]) attDraft[c.id] = { status: 'P', siteId: '', otMode: 'none', extraAmount: 0 };
        attDraft[c.id].siteId = siteId;
      });
      saveData({ sync: false });
      renderAttendanceEntry();
    });

    // Attendance draft interactions (Tick, Half Day, Split 2 Sites, Site, Auto OT, Additional Amount)
    $('attendanceEntryList').addEventListener('click', (e) => {
      const splitBtn = e.target.closest('[data-toggle-split]');
      if (splitBtn) {
        if (isDateLocked($('attDate').value)) return;
        const carpId = splitBtn.dataset.toggleSplit;
        if (!attDraft[carpId]) attDraft[carpId] = { status: 'P', splitMode: false, siteId: '', siteId2: '', otMode: 'none', extraAmount: 0 };
        const d = attDraft[carpId];
        d.splitMode = !d.splitMode;
        if (d.splitMode) {
          d.status = 'H';
          if (!d.siteId2 && state.sites.length > 1) {
            const other = state.sites.find((s) => s.id !== d.siteId);
            if (other) d.siteId2 = other.id;
          }
        } else {
          d.status = 'P';
        }
        renderAttendanceEntry();
        return;
      }
      const halfBtn = e.target.closest('[data-toggle-half]');
      if (!halfBtn) return;
      if (isDateLocked($('attDate').value)) return;
      const carpId = halfBtn.dataset.toggleHalf;
      if (!attDraft[carpId]) attDraft[carpId] = { status: 'P', splitMode: false, siteId: '', siteId2: '', otMode: 'none', extraAmount: 0 };
      attDraft[carpId].splitMode = false;
      attDraft[carpId].status = attDraft[carpId].status === 'H' ? 'P' : 'H';
      renderAttendanceEntry();
    });

    const updateAttRowDisplay = (row, carpId) => {
      const c = findCarpenter(carpId);
      if (!c) return;
      const d = attDraft[carpId];
      const otAmt = computeOtAmount(c.dailyRate, d.status, d.otMode);
      const half2 = d.splitMode && d.status !== 'A' ? num(c.dailyRate) * 0.5 : 0;
      row.querySelector('.att-est').textContent = money(
        computeEarned(c.dailyRate, d.status, otAmt, d.extraAmount) + half2
      );
      renderAttendanceLiveMeter();
    };

    $('attendanceEntryList').addEventListener('input', (e) => {
      if (!e.target.classList.contains('att-row-extra')) return;
      const row = e.target.closest('.att-row');
      if (!row) return;
      const carpId = row.dataset.carpId;
      if (!attDraft[carpId]) attDraft[carpId] = { status: 'P', siteId: '', otMode: 'none', extraAmount: 0 };
      attDraft[carpId].extraAmount = num(e.target.value);
      updateAttRowDisplay(row, carpId);
    });

    $('attendanceEntryList').addEventListener('change', (e) => {
      const row = e.target.closest('.att-row');
      if (!row) return;
      const carpId = row.dataset.carpId;
      if (!attDraft[carpId]) attDraft[carpId] = { status: 'P', siteId: '', otMode: 'none', extraAmount: 0 };
      if (e.target.classList.contains('att-tick-cb')) {
        attDraft[carpId].status = e.target.checked ? 'P' : 'A';
        if (!e.target.checked) {
          attDraft[carpId].otMode = 'none';
          attDraft[carpId].splitMode = false;
        }
        renderAttendanceEntry();
        return;
      }
      if (e.target.classList.contains('att-row-site')) {
        attDraft[carpId].siteId = e.target.value;
      }
      if (e.target.classList.contains('att-row-site2')) {
        attDraft[carpId].siteId2 = e.target.value;
      }
      if (e.target.classList.contains('att-row-ot-mode')) {
        attDraft[carpId].otMode = e.target.value;
        updateAttRowDisplay(row, carpId);
      }
      if (e.target.classList.contains('att-row-extra')) {
        attDraft[carpId].extraAmount = num(e.target.value);
        updateAttRowDisplay(row, carpId);
      }
    });

    // Save & Lock Attendance
    $('saveAttendanceBtn').addEventListener('click', () => {
      if (state.carpenters.length === 0) {
        showToast('Add carpenters first.');
        return;
      }
      const date = $('attDate').value || todayISO();
      if (isDateLocked(date)) {
        showToast('This date is locked. Unlock it first to edit.');
        return;
      }
      // Replace any previous entries for this date cleanly so unlocking & re-saving never duplicates
      state.attendance = state.attendance.filter((a) => a.date !== date);
      state.carpenters.forEach((c) => {
        const d = attDraft[c.id] || { status: 'P', splitMode: false, siteId: '', siteId2: '', otMode: 'none', extraAmount: 0 };
        if (d.splitMode && d.status !== 'A') {
          const otAmt = computeOtAmount(c.dailyRate, 'H', d.otMode);
          const extraAmt = num(d.extraAmount);
          const earned1 = computeEarned(c.dailyRate, 'H', otAmt, extraAmt);
          state.attendance.push({
            id: uid(),
            date,
            carpenterId: c.id,
            siteId: d.siteId || '',
            status: 'H',
            otMode: d.otMode || 'none',
            overtime: otAmt,
            extraAmount: extraAmt,
            earned: earned1
          });
          state.attendance.push({
            id: uid(),
            date,
            carpenterId: c.id,
            siteId: d.siteId2 || '',
            status: 'H',
            otMode: 'none',
            overtime: 0,
            extraAmount: 0,
            earned: computeEarned(c.dailyRate, 'H', 0, 0)
          });
        } else {
          const otAmt = computeOtAmount(c.dailyRate, d.status, d.otMode);
          const extraAmt = num(d.extraAmount);
          const earned = computeEarned(c.dailyRate, d.status, otAmt, extraAmt);
          state.attendance.push({
            id: uid(),
            date,
            carpenterId: c.id,
            siteId: d.siteId || '',
            status: d.status,
            otMode: d.status === 'A' ? 'none' : d.otMode || 'none',
            overtime: otAmt,
            extraAmount: extraAmt,
            earned
          });
        }
      });
      if (!state.lockedDates) state.lockedDates = {};
      state.lockedDates[date] = true;
      saveData();
      renderAll();
      showToast('Attendance saved & locked for ' + fmtDate(date));
    });

    if ($('attWhatsappBtn')) {
      $('attWhatsappBtn').addEventListener('click', () => {
        const d = $('attDate') ? $('attDate').value || todayISO() : todayISO();
        openWhatsApp(buildAttendanceReportWhatsAppText(d));
      });
    }
    if ($('waWeeklyBtn')) {
      $('waWeeklyBtn').addEventListener('click', () => {
        openWhatsApp(buildWeeklySummaryWhatsAppText());
      });
    }

    // Attendance filter
    $('attFilterSearch').addEventListener('input', renderAttendanceHistory);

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

    // Edit & Delete Site
    $('sitesTableWrap').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-site]');
      if (editBtn) {
        const s = findSite(editBtn.dataset.editSite);
        if (!s) return;
        $('esId').value = s.id;
        $('esName').value = s.name || '';
        $('esCare').value = s.contactPerson || '';
        $('esPhone').value = s.phone || '';
        $('esAddress').value = s.address || '';
        $('editSiteModal').classList.add('open');
        $('esName').focus();
        return;
      }
      const btn = e.target.closest('[data-del-site]');
      if (!btn) return;
      if (!confirm('Delete this client/site?')) return;
      state.sites = state.sites.filter((s) => s.id !== btn.dataset.delSite);
      saveData();
      renderAll();
      showToast('Client / Site deleted.');
    });

    $('cancelEditSiteBtn').addEventListener('click', () => {
      $('editSiteModal').classList.remove('open');
    });
    $('editSiteModal').addEventListener('click', (e) => {
      if (e.target === $('editSiteModal')) $('editSiteModal').classList.remove('open');
    });
    $('editSiteForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const id = $('esId').value;
      const s = findSite(id);
      if (!s) return;
      s.name = $('esName').value.trim();
      s.contactPerson = $('esCare').value.trim();
      s.phone = $('esPhone').value.trim();
      s.address = $('esAddress').value.trim();
      $('editSiteModal').classList.remove('open');
      saveData();
      renderAll();
      showToast('Client / Site updated.');
    });

    // Client Advance
    if ($('clientAdvSite')) {
      $('clientAdvSite').addEventListener('change', () => {
        const s = findSite($('clientAdvSite').value);
        if (s && $('clientAdvCareOf') && !$('clientAdvCareOf').value.trim()) {
          $('clientAdvCareOf').value = s.contactPerson || '';
        }
      });
    }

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
        paymentType: $('clientAdvType') ? $('clientAdvType').value : 'Advance Received',
        receivedBy: $('clientAdvReceivedBy') ? $('clientAdvReceivedBy').value.trim() : '',
        receivedFrom: $('clientAdvReceivedFrom') ? $('clientAdvReceivedFrom').value.trim() : '',
        careOf: $('clientAdvCareOf') ? $('clientAdvCareOf').value.trim() : '',
        note: $('clientAdvNote').value.trim()
      });
      $('clientAdvAmount').value = '';
      if ($('clientAdvReceivedBy')) $('clientAdvReceivedBy').value = '';
      if ($('clientAdvReceivedFrom')) $('clientAdvReceivedFrom').value = '';
      if ($('clientAdvCareOf')) $('clientAdvCareOf').value = '';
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
        receivedBy: $('payReceivedBy') ? $('payReceivedBy').value.trim() : '',
        receivedFrom: $('payReceivedFrom') ? $('payReceivedFrom').value.trim() : '',
        note: $('payNote').value.trim()
      });
      $('payAmount').value = '';
      if ($('payReceivedBy')) $('payReceivedBy').value = '';
      if ($('payReceivedFrom')) $('payReceivedFrom').value = '';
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
        receivedBy: $('advReceivedBy') ? $('advReceivedBy').value.trim() : '',
        receivedFrom: $('advReceivedFrom') ? $('advReceivedFrom').value.trim() : '',
        note: $('advNote').value.trim()
      });
      $('advAmount').value = '';
      if ($('advReceivedBy')) $('advReceivedBy').value = '';
      if ($('advReceivedFrom')) $('advReceivedFrom').value = '';
      $('advNote').value = '';
      saveData();
      renderAll();
      showToast('Advance recorded.');
    });

    // Delete Payment / Advance / Client Advance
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
        return;
      }
      const cAdvBtn = e.target.closest('[data-del-client-adv]');
      if (cAdvBtn) {
        state.clientAdvances = state.clientAdvances.filter((ca) => ca.id !== cAdvBtn.dataset.delClientAdv);
        saveData();
        renderAll();
        showToast('Client advance deleted.');
      }
    });

    if ($('cancelEditPayBtn')) {
      $('cancelEditPayBtn').addEventListener('click', () => $('editPaymentModal').classList.remove('open'));
    }
    if ($('editPaymentModal')) {
      $('editPaymentModal').addEventListener('click', (e) => {
        if (e.target === $('editPaymentModal')) $('editPaymentModal').classList.remove('open');
      });
    }
    if ($('editPaymentForm')) {
      $('editPaymentForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const id = $('epId').value;
        const kind = $('epKind').value;
        const list =
          kind === 'Wage Paid'
            ? state.wagePayments
            : kind === 'Client Advance'
              ? state.clientAdvances
              : state.carpenterAdvances;
        const rec = list.find((x) => x.id === id);
        if (!rec) return;
        rec.date = $('epDate').value || rec.date;
        rec.amount = num($('epAmount').value);
        if (kind === 'Client Advance' && $('epPaymentType')) {
          rec.paymentType = $('epPaymentType').value;
        }
        rec.receivedBy = $('epReceivedBy').value.trim();
        if ($('epReceivedFrom')) rec.receivedFrom = $('epReceivedFrom').value.trim();
        if ($('epCareOf')) rec.careOf = $('epCareOf').value.trim();
        rec.note = $('epNote').value.trim();
        $('editPaymentModal').classList.remove('open');
        saveData();
        renderAll();
        const pdModal = $('personDetailsModal');
        if (pdModal && pdModal.classList.contains('open')) {
          if (pdModal.dataset.viewType === 'carp' && pdModal.dataset.viewId) {
            openCarpenterDetailsModal(pdModal.dataset.viewId);
          } else if (pdModal.dataset.viewType === 'site' && pdModal.dataset.viewId) {
            openSiteDetailsModal(pdModal.dataset.viewId);
          }
        }
        showToast('Payment updated.');
      });
    }

    // Global Click Handlers for Date Full Details, Name Full Details, Edit Attendance, Lock Toggle
    document.addEventListener('click', (e) => {
      const dateBtn = e.target.closest('[data-open-date]');
      if (dateBtn) {
        openDateDetailsModal(dateBtn.dataset.openDate);
        return;
      }
      const carpBtn = e.target.closest('[data-open-carp]');
      if (carpBtn) {
        openCarpenterDetailsModal(carpBtn.dataset.openCarp);
        return;
      }
      const siteBtn = e.target.closest('[data-open-site]');
      if (siteBtn) {
        openSiteDetailsModal(siteBtn.dataset.openSite);
        return;
      }
      const editTxBtn = e.target.closest('[data-edit-tx]');
      if (editTxBtn) {
        const [kind, id] = editTxBtn.dataset.editTx.split('|');
        openEditPaymentModal(kind, id);
        return;
      }
      const waCarpBtn = e.target.closest('[data-wa-carp]');
      if (waCarpBtn) {
        const carpId = waCarpBtn.dataset.waCarp;
        const c = findCarpenter(carpId);
        openWhatsApp(buildCarpenterStatusWhatsAppText(carpId), c?.phone || '');
        return;
      }
      const waTxBtn = e.target.closest('[data-wa-tx]');
      if (waTxBtn) {
        const [kind, id] = waTxBtn.dataset.waTx.split('|');
        const receipt = buildPaymentReceiptWhatsAppText(kind, id);
        if (receipt) openWhatsApp(receipt.text, receipt.phone);
        return;
      }
      const waDateBtn = e.target.closest('[data-wa-date]');
      if (waDateBtn) {
        openWhatsApp(buildAttendanceReportWhatsAppText(waDateBtn.dataset.waDate));
        return;
      }
      const siteMatBtn = e.target.closest('[data-open-site-materials]');
      if (siteMatBtn) {
        openSiteMaterialsModal(siteMatBtn.dataset.openSiteMaterials);
        return;
      }
      const siteMatExcel = e.target.closest('[data-site-mat-excel]');
      if (siteMatExcel) {
        const sId = siteMatExcel.dataset.siteMatExcel;
        const sName = findSite(sId)?.name || 'Site';
        const items = (state.materialRequests || []).filter((m) => m.siteId === sId);
        const sheet = {
          name: 'Site Materials',
          title: `${sName} - Material Request & Stock List`,
          subtitle: `Generated on ${fmtDate(todayISO())} (${items.length} entries)`,
          headers: ['Date', 'Material', 'Size / Spec', 'Qty', 'Unit', 'Status', 'Note'],
          colWidths: [95, 175, 120, 70, 75, 105, 170],
          rows: items.map((m) => [fmtDate(m.date || ''), m.name || '', m.spec || '', num(m.qty), m.unit || 'Nos', m.status || 'Requested', m.note || ''])
        };
        const safe = sName.replace(/[^a-zA-Z0-9_-]/g, '_');
        downloadExcelWorkbook(`${safe}-materials-${todayISO()}.xls`, [sheet]);
        showToast(`Excel downloaded for ${sName}`);
        return;
      }
      const siteMatPdf = e.target.closest('[data-site-mat-pdf]');
      if (siteMatPdf) {
        const sId = siteMatPdf.dataset.siteMatPdf;
        const sName = findSite(sId)?.name || 'Site';
        const items = (state.materialRequests || []).filter((m) => m.siteId === sId);
        const blob = buildMaterialPdfBytes(items, sName);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        const safe = sName.replace(/[^a-zA-Z0-9_-]/g, '_');
        a.download = `${safe}-materials-${todayISO()}.pdf`;
        a.click();
        URL.revokeObjectURL(a.href);
        showToast(`PDF downloaded for ${sName}`);
        return;
      }
      const editAttBtn = e.target.closest('[data-edit-att]');
      if (editAttBtn) {
        openEditAttendanceModal(editAttBtn.dataset.editAtt);
        return;
      }
      const delAttBtn = e.target.closest('[data-del-att]');
      if (delAttBtn) {
        const rec = state.attendance.find((a) => a.id === delAttBtn.dataset.delAtt);
        const recDate = rec?.date;
        state.attendance = state.attendance.filter((a) => a.id !== delAttBtn.dataset.delAtt);
        saveData();
        renderAll();
        if (recDate && $('dateDetailsModal')?.classList.contains('open')) openDateDetailsModal(recDate);
        showToast('Attendance entry deleted.');
        return;
      }
      const lockBtn = e.target.closest('[data-toggle-lock-date]');
      if (lockBtn) {
        const d = lockBtn.dataset.toggleLockDate;
        if (!state.lockedDates) state.lockedDates = {};
        if (state.lockedDates[d]) {
          delete state.lockedDates[d];
          showToast('Date unlocked: ' + d);
        } else {
          state.lockedDates[d] = true;
          showToast('Date locked: ' + d);
        }
        saveData();
        renderAll();
        openDateDetailsModal(d);
      }
    });

    if ($('closeDateDetailsBtn')) {
      $('closeDateDetailsBtn').addEventListener('click', () => $('dateDetailsModal').classList.remove('open'));
    }
    if ($('dateDetailsModal')) {
      $('dateDetailsModal').addEventListener('click', (e) => {
        if (e.target === $('dateDetailsModal')) $('dateDetailsModal').classList.remove('open');
      });
    }
    if ($('closePersonDetailsBtn')) {
      $('closePersonDetailsBtn').addEventListener('click', () => $('personDetailsModal').classList.remove('open'));
    }
    if ($('personDetailsModal')) {
      $('personDetailsModal').addEventListener('click', (e) => {
        if (e.target === $('personDetailsModal')) $('personDetailsModal').classList.remove('open');
      });
    }
    if ($('cancelEditAttBtn')) {
      $('cancelEditAttBtn').addEventListener('click', () => $('editAttendanceModal').classList.remove('open'));
    }
    if ($('editAttendanceModal')) {
      $('editAttendanceModal').addEventListener('click', (e) => {
        if (e.target === $('editAttendanceModal')) $('editAttendanceModal').classList.remove('open');
      });
    }
    if ($('editAttendanceForm')) {
      $('editAttendanceForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const id = $('eaId').value;
        const rec = state.attendance.find((a) => a.id === id);
        if (!rec) return;
        const carp = findCarpenter(rec.carpenterId);
        const dailyRate = carp ? num(carp.dailyRate) : 0;
        rec.date = $('eaDate').value || rec.date;
        rec.siteId = $('eaSite').value || '';
        rec.status = $('eaStatus').value;
        rec.otMode = rec.status === 'A' ? 'none' : $('eaOtMode').value;
        rec.overtime = computeOtAmount(dailyRate, rec.status, rec.otMode);
        rec.extraAmount = num($('eaExtra').value);
        rec.earned = computeEarned(dailyRate, rec.status, rec.overtime, rec.extraAmount);
        $('editAttendanceModal').classList.remove('open');
        saveData();
        renderAll();
        if ($('dateDetailsModal')?.classList.contains('open')) openDateDetailsModal(rec.date);
        if ($('personDetailsModal')?.classList.contains('open')) openCarpenterDetailsModal(rec.carpenterId);
        showToast('Attendance updated.');
      });
    }

    // Reports & Wages Sub-Tabs
    if ($('repSubTabs')) {
      $('repSubTabs').addEventListener('click', (e) => {
        const btn = e.target.closest('.sub-tab-btn');
        if (!btn) return;
        const targetId = btn.dataset.repTab;
        document.querySelectorAll('#repSubTabs .sub-tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        document.querySelectorAll('.rep-sub-panel').forEach((p) => p.classList.remove('active'));
        if ($(targetId)) $(targetId).classList.add('active');
      });
    }

    // Reports Filters & Print
    ['repFilterSite', 'repFilterCarp', 'repStart', 'repEnd'].forEach((id) => {
      if ($(id)) $(id).addEventListener('change', renderSiteCarpenterReport);
    });
    if ($('printAllReportsBtn')) {
      $('printAllReportsBtn').addEventListener('click', () => window.print());
    }

    // Weekly Summary & Print
    $('calcWeekBtn').addEventListener('click', renderWeeklySummary);
    $('weekStart').addEventListener('change', renderWeeklySummary);
    $('weekEnd').addEventListener('change', renderWeeklySummary);
    $('printSummaryBtn').addEventListener('click', () => window.print());

    // Invoice Events
    ['invBizName', 'invBizPhone', 'invNumber', 'invDate', 'invClientName', 'invClientPhone', 'invClientAddress', 'invAdvancePaid', 'invAdvanceDate', 'invAdvanceFrom', 'invSqftRate', 'invDiscountPct', 'invNotes'].forEach((id) => {
      if (!$(id)) return;
      $(id).addEventListener('input', () => {
        if (id === 'invSqftRate') renderSqftItems();
        renderInvoicePreview();
        saveInvoiceDraft({ sync: false });
      });
    });

    if ($('invAddSqftBtn')) {
      $('invAddSqftBtn').addEventListener('click', () => {
        const defaultRate = $('invSqftRate') ? num($('invSqftRate').value) : 150;
        invSqftItems.push({ itemName: '', elevation: '', areas: [{ h: 0, w: 0 }], cutouts: [{ h: 0, w: 0 }], rate: defaultRate });
        renderSqftItems();
        renderInvoicePreview();
        saveInvoiceDraft({ sync: true });
      });
    }

    if ($('invSqftItemsWrap')) {
      $('invSqftItemsWrap').addEventListener('input', (e) => {
        const row = e.target.closest('tr[data-sqft-idx]');
        if (!row) return;
        const idx = Number(row.dataset.sqftIdx);
        const it = invSqftItems[idx];
        if (!it) return;
        if (!Array.isArray(it.areas)) it.areas = normalizeAreas(it);
        if (!Array.isArray(it.cutouts)) it.cutouts = normalizeCutouts(it);
        if (e.target.classList.contains('sq-name')) it.itemName = e.target.value;
        if (e.target.classList.contains('sq-elev')) it.elevation = e.target.value;
        if (e.target.classList.contains('sq-ah')) {
          const aIdx = Number(e.target.dataset.areaIdx);
          if (it.areas[aIdx]) it.areas[aIdx].h = num(e.target.value);
        }
        if (e.target.classList.contains('sq-aw')) {
          const aIdx = Number(e.target.dataset.areaIdx);
          if (it.areas[aIdx]) it.areas[aIdx].w = num(e.target.value);
        }
        if (e.target.classList.contains('sq-ch')) {
          const cIdx = Number(e.target.dataset.cutoutIdx);
          if (it.cutouts[cIdx]) it.cutouts[cIdx].h = num(e.target.value);
        }
        if (e.target.classList.contains('sq-cw')) {
          const cIdx = Number(e.target.dataset.cutoutIdx);
          if (it.cutouts[cIdx]) it.cutouts[cIdx].w = num(e.target.value);
        }
        if (e.target.classList.contains('sq-rate')) {
          it.rate = num(e.target.value);
        }
        const sqftRate = $('invSqftRate') ? num($('invSqftRate').value) : 150;
        const m = computeSqftItemMetrics(it, sqftRate);
        row.querySelector('.sq-sqft').innerHTML = `<strong>${m.sqft}</strong>`;
        row.querySelector('.sq-price').innerHTML = `<strong>${money(m.price)}</strong>`;
        renderInvoicePreview();
        saveInvoiceDraft({ sync: false });
      });

      $('invSqftItemsWrap').addEventListener('click', (e) => {
        const addAreaBtn = e.target.closest('[data-add-area]');
        if (addAreaBtn) {
          const idx = Number(addAreaBtn.dataset.addArea);
          const it = invSqftItems[idx];
          if (!it) return;
          if (!Array.isArray(it.areas)) it.areas = normalizeAreas(it);
          it.areas.push({ h: 0, w: 0 });
          renderSqftItems();
          renderInvoicePreview();
          saveInvoiceDraft({ sync: true });
          return;
        }
        const delAreaBtn = e.target.closest('[data-del-area]');
        if (delAreaBtn) {
          const [idx, aIdx] = delAreaBtn.dataset.delArea.split('|').map(Number);
          const it = invSqftItems[idx];
          if (!it || !Array.isArray(it.areas)) return;
          if (it.areas.length > 1) it.areas.splice(aIdx, 1);
          renderSqftItems();
          renderInvoicePreview();
          saveInvoiceDraft({ sync: true });
          return;
        }
        const addCutBtn = e.target.closest('[data-add-cutout]');
        if (addCutBtn) {
          const idx = Number(addCutBtn.dataset.addCutout);
          const it = invSqftItems[idx];
          if (!it) return;
          if (!Array.isArray(it.cutouts)) it.cutouts = normalizeCutouts(it);
          it.cutouts.push({ h: 0, w: 0 });
          renderSqftItems();
          renderInvoicePreview();
          saveInvoiceDraft({ sync: true });
          return;
        }
        const delCutBtn = e.target.closest('[data-del-cutout]');
        if (delCutBtn) {
          const [idx, cIdx] = delCutBtn.dataset.delCutout.split('|').map(Number);
          const it = invSqftItems[idx];
          if (!it || !Array.isArray(it.cutouts)) return;
          if (it.cutouts.length > 1) it.cutouts.splice(cIdx, 1);
          renderSqftItems();
          renderInvoicePreview();
          saveInvoiceDraft({ sync: true });
          return;
        }
        const delBtn = e.target.closest('[data-del-sqft]');
        if (!delBtn) return;
        const idx = Number(delBtn.dataset.delSqft);
        if (invSqftItems.length <= 1) {
          invSqftItems = [{ itemName: '', elevation: '', areas: [{ h: 0, w: 0 }], cutouts: [{ h: 0, w: 0 }] }];
        } else {
          invSqftItems.splice(idx, 1);
        }
        renderSqftItems();
        renderInvoicePreview();
        saveInvoiceDraft({ sync: true });
      });
    }
    $('invTemplate').addEventListener('change', () => {
      renderInvoicePreview();
      saveInvoiceDraft({ sync: true });
    });
    if ($('invDocType')) {
      $('invDocType').addEventListener('change', () => {
        if (!editingInvoiceId && $('invNumber')) {
          const cur = $('invNumber').value.trim();
          if (!cur || /^(INV|QUOT|PI)-/i.test(cur)) {
            $('invNumber').value = getNextInvoiceNumber($('invDocType').value);
          }
        }
        renderInvoicePreview();
        saveInvoiceDraft({ sync: true });
      });
    }

    $('invSiteSelect').addEventListener('change', () => {
      const site = findSite($('invSiteSelect').value);
      if (site) {
        $('invClientName').value = site.name || '';
        $('invClientPhone').value = site.phone || '';
        $('invClientAddress').value = site.address || '';
      }
      renderInvoicePreview();
      renderInvoiceSiteSummary();
      saveInvoiceDraft({ sync: true });
    });

    $('invLoadSiteBtn').addEventListener('click', () => {
      const siteId = $('invSiteSelect').value;
      if (!siteId) {
        showToast('Select a Client / Site first.');
        return;
      }
      const site = findSite(siteId);
      const entries = state.attendance.filter((a) => a.siteId === siteId);
      const laborCost = entries.reduce((s, a) => s + num(a.earned), 0);
      const advReceived = state.clientAdvances
        .filter((ca) => ca.siteId === siteId)
        .reduce((s, ca) => s + num(ca.amount), 0);

      invItems = [
        {
          description: `Carpentry Labor - ${site ? site.name : 'Site'} (${entries.length} entries)`,
          unit: 'qty',
          qty: 1,
          widthMm: 0,
          heightMm: 0,
          rate: laborCost
        }
      ];
      $('invAdvancePaid').value = String(advReceived);
      renderInvoiceItems();
      saveInvoiceDraft({ sync: true });
      showToast('Loaded site labor & advances.');
    });

    $('invAddItemBtn').addEventListener('click', () => {
      invItems.push({ description: '', unit: 'sqft', qty: 1, widthMm: 0, heightMm: 0, rate: 0 });
      renderInvoiceItems();
      saveInvoiceDraft({ sync: true });
    });

    $('invQuickPickItem').addEventListener('change', () => {
      const idxStr = $('invQuickPickItem').value;
      if (idxStr === '') return;
      const saved = (state.savedInvoiceItems || [])[Number(idxStr)];
      if (!saved) return;
      const newItem = {
        description: saved.description,
        unit: 'qty',
        qty: 1,
        widthMm: 0,
        heightMm: 0,
        rate: 0
      };
      if (invItems.length === 1 && !invItems[0].description.trim() && num(invItems[0].rate) === 0) {
        invItems[0] = newItem;
      } else {
        invItems.push(newItem);
      }
      $('invQuickPickItem').value = '';
      renderInvoiceItems();
      saveInvoiceDraft({ sync: true });
      showToast('Added saved description: ' + saved.description);
    });

    $('invManageSavedBtn').addEventListener('click', () => {
      renderSavedItemsModal();
      $('savedItemsModal').classList.add('open');
    });
    $('closeSavedItemsBtn').addEventListener('click', () => {
      $('savedItemsModal').classList.remove('open');
    });
    $('savedItemsModal').addEventListener('click', (e) => {
      if (e.target === $('savedItemsModal')) $('savedItemsModal').classList.remove('open');
    });
    $('savedItemsModalList').addEventListener('change', (e) => {
      if (!e.target.classList.contains('sv-unit')) return;
      const card = e.target.closest('[data-sv-idx]');
      if (!card) return;
      const idx = Number(card.dataset.svIdx);
      const item = state.savedInvoiceItems[idx];
      if (!item) return;
      item.unit = e.target.value;
      renderSavedItemsModal();
    });
    $('savedItemsModalList').addEventListener('click', (e) => {
      const saveBtn = e.target.closest('[data-save-sv]');
      if (saveBtn) {
        const idx = Number(saveBtn.dataset.saveSv);
        const card = saveBtn.closest('[data-sv-idx]');
        const item = state.savedInvoiceItems[idx];
        if (!item || !card) return;
        item.description = card.querySelector('.sv-desc').value.trim() || item.description;
        saveData();
        renderSavedItemsCatalog();
        renderInvoiceItems();
        renderSavedItemsModal();
        showToast('Saved description updated.');
        return;
      }
      const delBtn = e.target.closest('[data-del-sv]');
      if (delBtn) {
        const idx = Number(delBtn.dataset.delSv);
        state.savedInvoiceItems.splice(idx, 1);
        saveData();
        renderSavedItemsCatalog();
        renderInvoiceItems();
        renderSavedItemsModal();
        showToast('Saved item deleted.');
      }
    });

    $('invClearDraftBtn').addEventListener('click', () => {
      if ($('matDate')) $('matDate').value = todayISO();
      if ($('matIndentDate')) $('matIndentDate').value = todayISO();
      resetInvoiceFormToBlank({ sync: true });
      showToast('Started fresh invoice.');
    });

    $('invItemsWrap').addEventListener('change', (e) => {
      const row = e.target.closest('.inv-item-row');
      if (!row) return;
      const idx = Number(row.dataset.invIdx);
      const item = invItems[idx];
      if (!item) return;
      if (e.target.classList.contains('inv-it-saved')) {
        const sIdx = e.target.value;
        if (sIdx === '') return;
        const saved = (state.savedInvoiceItems || [])[Number(sIdx)];
        if (saved) {
          item.description = saved.description;
          renderInvoiceItems();
          saveInvoiceDraft({ sync: true });
        }
        return;
      }
      if (e.target.classList.contains('inv-it-unit')) {
        item.unit = e.target.value;
        renderInvoiceItems();
        saveInvoiceDraft({ sync: true });
        return;
      }
      if (rememberInvoiceItem(item)) renderSavedItemsCatalog();
      saveInvoiceDraft({ sync: true });
    });

    $('invItemsWrap').addEventListener('input', (e) => {
      const row = e.target.closest('.inv-item-row');
      if (!row) return;
      const idx = Number(row.dataset.invIdx);
      const item = invItems[idx];
      if (!item) return;
      if (e.target.classList.contains('inv-it-desc')) {
        item.description = e.target.value;
        const match = (state.savedInvoiceItems || []).find(
          (s) => s.description.toLowerCase() === item.description.trim().toLowerCase()
        );
        if (match && num(item.rate) === 0) {
          item.unit = match.unit || 'qty';
          item.qty = num(match.qty || 1);
          item.widthMm = num(match.widthMm || 0);
          item.heightMm = num(match.heightMm || 0);
          item.rate = num(match.rate);
          renderInvoiceItems();
          saveInvoiceDraft({ sync: false });
          return;
        }
      }
      if (e.target.classList.contains('inv-it-qty')) item.qty = num(e.target.value);
      if (e.target.classList.contains('inv-it-wmm')) item.widthMm = num(e.target.value);
      if (e.target.classList.contains('inv-it-hmm')) item.heightMm = num(e.target.value);
      if (e.target.classList.contains('inv-it-rate')) item.rate = num(e.target.value);
      const m = computeInvItemMetrics(item);
      row.querySelector('.inv-item-amt').textContent = money(m.amount);
      renderInvoicePreview();
      saveInvoiceDraft({ sync: false });
    });

    $('invItemsWrap').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del-inv-item]');
      if (!btn) return;
      const idx = Number(btn.dataset.delInvItem);
      if (invItems.length <= 1) {
        invItems = [{ description: '', unit: 'qty', qty: 1, widthMm: 0, heightMm: 0, rate: 0 }];
      } else {
        invItems.splice(idx, 1);
      }
      renderInvoiceItems();
      saveInvoiceDraft({ sync: true });
    });

    if ($('invPrintBtn')) {
      $('invPrintBtn').addEventListener('click', () => {
        const inv = getInvoiceFormValues();
        const oldTitle = document.title;
        document.title = `${inv.invNumber} - ${inv.clientName}`;
        window.print();
        document.title = oldTitle;
      });
    }

    if ($('invDownloadPdfBtn')) {
      $('invDownloadPdfBtn').addEventListener('click', () => {
        const inv = getInvoiceFormValues();
        const blob = buildInvoicePdfBytes(inv);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        const safeName = (inv.invNumber || 'Invoice').replace(/[^a-zA-Z0-9_-]/g, '_');
        a.download = `${safeName}.pdf`;
        a.click();
        URL.revokeObjectURL(a.href);
        showToast('PDF downloaded!');
      });
    }

    if ($('invWhatsappBtn')) {
      $('invWhatsappBtn').addEventListener('click', () => {
        const inv = getInvoiceFormValues();
        const text = buildInvoiceWhatsAppText(inv);
        openWhatsApp(text, inv.clientPhone);
      });
    }

    if ($('invSharePdfBtn')) {
      $('invSharePdfBtn').addEventListener('click', async () => {
        const inv = getInvoiceFormValues();
        const blob = buildInvoicePdfBytes(inv);
        const safeName = (inv.invNumber || 'Invoice').replace(/[^a-zA-Z0-9_-]/g, '_');
        await sharePdfToWhatsAppOrDownload(blob, `${safeName}.pdf`, buildInvoiceWhatsAppText(inv), inv.clientPhone);
      });
    }

    const loadInvoiceIntoForm = (inv, { editMode = false } = {}) => {
      if (!inv) return;
      editingInvoiceId = editMode ? inv.id : null;
      if ($('invSiteSelect')) $('invSiteSelect').value = inv.siteId || '';
      $('invBizName').value = inv.bizName || 'Vinod Monteiro';
      $('invBizPhone').value = inv.bizPhone || '8123612333';
      $('invNumber').value = inv.invNumber || '';
      $('invDate').value = inv.invDate || todayISO();
      $('invClientName').value = inv.clientName || '';
      $('invClientPhone').value = inv.clientPhone || '';
      $('invClientAddress').value = inv.clientAddress || '';
      $('invAdvancePaid').value = String(inv.advancePaid || 0);
      if ($('invAdvanceDate')) $('invAdvanceDate').value = inv.advanceDate || '';
      if ($('invAdvanceFrom')) $('invAdvanceFrom').value = inv.advanceFrom || '';
      $('invNotes').value = inv.notes || '';
      if ($('invSqftRate')) $('invSqftRate').value = String(inv.sqftRate ?? 150);
      if ($('invDiscountPct')) $('invDiscountPct').value = String(inv.discountPct ?? 0);
      if ($('invTemplate')) $('invTemplate').value = inv.template || 'slate';
      if ($('invDocType')) $('invDocType').value = inv.docType || 'INVOICE';
      invSqftItems = Array.isArray(inv.sqftItems) && inv.sqftItems.length
        ? inv.sqftItems.map((it) => ({
            itemName: it.itemName || '',
            elevation: it.elevation || '',
            areas: normalizeAreas(it),
            cutouts: normalizeCutouts(it),
            rate: it.rate !== undefined && it.rate !== null ? num(it.rate) : num(inv.sqftRate ?? 150)
          }))
        : [{ itemName: 'KITCHEN', elevation: 'A', areas: [{ h: 0, w: 0 }], cutouts: [{ h: 0, w: 0 }], rate: num(inv.sqftRate ?? 150) }];
      invItems = Array.isArray(inv.items) && inv.items.length
        ? inv.items.map((it) => ({
            description: it.description,
            unit: it.unit || 'qty',
            qty: it.qty,
            widthMm: it.widthMm || 0,
            heightMm: it.heightMm || 0,
            rate: it.rate
          }))
        : [{ description: 'Carpentry Work / Labor', unit: 'qty', qty: 1, widthMm: 0, heightMm: 0, rate: 0 }];
      updateInvoiceEditBanner();
      renderInvoiceItems();
      renderInvoiceSiteSummary();
    };

    if ($('invEditBanner')) {
      $('invEditBanner').addEventListener('click', (e) => {
        if (e.target.closest('#invCancelEditBtn')) {
          editingInvoiceId = null;
          updateInvoiceEditBanner();
          showToast('Exited edit mode.');
        }
      });
    }

    $('invSaveBtn').addEventListener('click', () => {
      const inv = getInvoiceFormValues();
      if (editingInvoiceId) {
        const idx = state.invoices.findIndex((x) => x.id === editingInvoiceId);
        if (idx !== -1) {
          const err = validateInvoiceBeforeSave(inv, { excludeId: editingInvoiceId });
          if (err) {
            showToast(err);
            return;
          }
          state.invoices[idx] = {
            ...state.invoices[idx],
            ...inv,
            id: editingInvoiceId,
            updatedAt: new Date().toISOString()
          };
          resetInvoiceFormToBlank({ sync: true });
          renderSavedInvoices();
          showToast('Invoice updated! Form cleared for next invoice.');
          return;
        }
      }
      const err = validateInvoiceBeforeSave(inv, { excludeId: null });
      if (err) {
        showToast(err);
        return;
      }
      state.invoices.push({
        id: uid(),
        ...inv,
        createdAt: new Date().toISOString()
      });
      resetInvoiceFormToBlank({ sync: true });
      renderSavedInvoices();
      showToast(`Invoice ${inv.invNumber} saved! Form cleared for next invoice.`);
    });

    if ($('invSaveNewBtn')) {
      $('invSaveNewBtn').addEventListener('click', () => {
        const inv = getInvoiceFormValues();
        if (isDuplicateInvoiceNumber(inv.invNumber)) {
          inv.invNumber = getNextInvoiceNumber(inv.docType);
        }
        const err = validateInvoiceBeforeSave(inv, { excludeId: null });
        if (err) {
          showToast(err);
          return;
        }
        state.invoices.push({
          id: uid(),
          ...inv,
          createdAt: new Date().toISOString()
        });
        resetInvoiceFormToBlank({ sync: true });
        renderSavedInvoices();
        showToast(`Saved as new invoice ${inv.invNumber}!`);
      });
    }

    if ($('invHistoryClientFilter')) {
      $('invHistoryClientFilter').addEventListener('change', renderSavedInvoices);
    }
    if ($('invHistoryDocFilter')) {
      $('invHistoryDocFilter').addEventListener('change', renderSavedInvoices);
    }
    if ($('clientWiseInvoicesSummary')) {
      $('clientWiseInvoicesSummary').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-filter-inv-client]');
        if (!btn) return;
        if ($('invHistoryClientFilter')) {
          $('invHistoryClientFilter').value = btn.dataset.filterInvClient;
        }
        renderSavedInvoices();
        const wrap = $('savedInvoicesWrap');
        if (wrap) wrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }

    const runSavedInvoiceAction = (target) => {
      const printBtn = target.closest('[data-print-inv]');
      if (printBtn) {
        const inv = state.invoices.find((x) => x.id === printBtn.dataset.printInv);
        if (!inv) return true;
        if ($('invActionsModal')) $('invActionsModal').classList.remove('open');
        renderInvoicePreview(inv);
        const oldTitle = document.title;
        document.title = `${inv.invNumber} - ${inv.clientName}`;
        window.print();
        document.title = oldTitle;
        renderInvoicePreview();
        return true;
      }
      const pdfBtn = target.closest('[data-pdf-inv]');
      if (pdfBtn) {
        const inv = state.invoices.find((x) => x.id === pdfBtn.dataset.pdfInv);
        if (!inv) return true;
        if ($('invActionsModal')) $('invActionsModal').classList.remove('open');
        const blob = buildInvoicePdfBytes(inv);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        const safeName = (inv.invNumber || 'Invoice').replace(/[^a-zA-Z0-9_-]/g, '_');
        a.download = `${safeName}.pdf`;
        a.click();
        URL.revokeObjectURL(a.href);
        showToast(`Downloaded ${safeName}.pdf`);
        return true;
      }
      const waBtn = target.closest('[data-wa-inv]');
      if (waBtn) {
        const inv = state.invoices.find((x) => x.id === waBtn.dataset.waInv);
        if (!inv) return true;
        if ($('invActionsModal')) $('invActionsModal').classList.remove('open');
        openWhatsApp(buildInvoiceWhatsAppText(inv), inv.clientPhone);
        return true;
      }
      const sharePdfBtn = target.closest('[data-share-pdf-inv]');
      if (sharePdfBtn) {
        const inv = state.invoices.find((x) => x.id === sharePdfBtn.dataset.sharePdfInv);
        if (!inv) return true;
        if ($('invActionsModal')) $('invActionsModal').classList.remove('open');
        const blob = buildInvoicePdfBytes(inv);
        const safeName = (inv.invNumber || 'Invoice').replace(/[^a-zA-Z0-9_-]/g, '_');
        sharePdfToWhatsAppOrDownload(blob, `${safeName}.pdf`, buildInvoiceWhatsAppText(inv), inv.clientPhone);
        return true;
      }
      const delBtn = target.closest('[data-del-inv]');
      if (delBtn) {
        const delId = delBtn.dataset.delInv;
        if ($('invActionsModal')) $('invActionsModal').classList.remove('open');
        if (editingInvoiceId === delId) editingInvoiceId = null;
        if (viewedInvoiceId === delId) viewedInvoiceId = null;
        state.invoices = state.invoices.filter((x) => x.id !== delId);
        saveData();
        updateInvoicePreviewBar();
        renderSavedInvoices();
        showToast('Invoice deleted.');
        return true;
      }
      return false;
    };

    if ($('invoicePreviewBar')) {
      $('invoicePreviewBar').addEventListener('click', (e) => {
        if (e.target.closest('#closeInvPreviewBarBtn')) {
          viewedInvoiceId = null;
          updateInvoicePreviewBar();
          resetInvoiceFormToBlank({ sync: false });
          return;
        }
        runSavedInvoiceAction(e.target);
      });
    }

    if ($('invActionsBody')) {
      $('invActionsBody').addEventListener('click', (e) => {
        runSavedInvoiceAction(e.target);
      });
    }
    if ($('closeInvActionsBtn') && $('invActionsModal')) {
      $('closeInvActionsBtn').addEventListener('click', () => {
        $('invActionsModal').classList.remove('open');
      });
      $('invActionsModal').addEventListener('click', (e) => {
        if (e.target === $('invActionsModal')) $('invActionsModal').classList.remove('open');
      });
    }

    $('savedInvoicesWrap').addEventListener('click', (e) => {
      const viewBtn = e.target.closest('[data-view-inv]');
      if (viewBtn) {
        const inv = state.invoices.find((x) => x.id === viewBtn.dataset.viewInv);
        if (!inv) return;
        viewedInvoiceId = inv.id;
        loadInvoiceIntoForm(inv, { editMode: false });
        updateInvoicePreviewBar();
        const prev = $('invoicePreviewCard');
        if (prev) prev.scrollIntoView({ behavior: 'smooth', block: 'start' });
        showToast(`Viewing ${inv.invNumber}`);
        return;
      }
      const loadBtn = e.target.closest('[data-load-inv]');
      if (loadBtn) {
        const inv = state.invoices.find((x) => x.id === loadBtn.dataset.loadInv);
        if (!inv) return;
        viewedInvoiceId = null;
        updateInvoicePreviewBar();
        loadInvoiceIntoForm(inv, { editMode: true });
        const formCard = document.querySelector('#tab-invoice .card');
        if (formCard) formCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        showToast(`Editing ${inv.invNumber} — make changes and click Update Invoice.`);
        return;
      }
      const moreBtn = e.target.closest('[data-more-inv]');
      if (moreBtn) {
        const inv = state.invoices.find((x) => x.id === moreBtn.dataset.moreInv);
        if (!inv || !$('invActionsModal') || !$('invActionsBody')) return;
        if ($('invActionsTitle')) {
          $('invActionsTitle').textContent = `🧾 ${inv.invNumber} — ${inv.clientName}`;
        }
        $('invActionsBody').innerHTML = `
          <button class="btn btn-secondary" data-print-inv="${esc(inv.id)}" type="button">🖨 Print Invoice</button>
          <button class="btn btn-success" data-pdf-inv="${esc(inv.id)}" type="button">📥 Download PDF</button>
          <button class="btn btn-success" data-wa-inv="${esc(inv.id)}" type="button">💬 Send on WhatsApp</button>
          <button class="btn btn-primary" data-share-pdf-inv="${esc(inv.id)}" type="button">📤 Share PDF (WhatsApp)</button>
          <hr style="border:none;border-top:1px solid var(--border);margin:4px 0;" />
          <button class="btn btn-danger" data-del-inv="${esc(inv.id)}" type="button">🗑️ Delete Invoice</button>
        `;
        $('invActionsModal').classList.add('open');
        return;
      }
      runSavedInvoiceAction(e.target);
    });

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
            clientAdvances: Array.isArray(parsed.clientAdvances) ? parsed.clientAdvances : [],
            invoices: Array.isArray(parsed.invoices) ? parsed.invoices : []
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

    // Excel Exports
    if ($('downloadSelectedExcelBtn')) {
      $('downloadSelectedExcelBtn').addEventListener('click', () => {
        const key = $('excelReportSelect') ? $('excelReportSelect').value : 'complete';
        exportReportToExcel(key);
      });
    }
    if ($('downloadCompleteExcelBtn')) {
      $('downloadCompleteExcelBtn').addEventListener('click', () => exportReportToExcel('complete'));
    }
    if ($('repWhatsappBtn')) {
      $('repWhatsappBtn').addEventListener('click', () => {
        const key = $('excelReportSelect') ? $('excelReportSelect').value : 'complete';
        openWhatsApp(buildReportWhatsAppText(key));
      });
    }
    if ($('repSharePdfBtn')) {
      $('repSharePdfBtn').addEventListener('click', async () => {
        const key = $('excelReportSelect') ? $('excelReportSelect').value : 'complete';
        const blob = buildReportPdfBytes(key);
        const filename = `carpenter-report-${key}-${todayISO()}.pdf`;
        await sharePdfToWhatsAppOrDownload(blob, filename, buildReportWhatsAppText(key));
      });
    }
    if ($('expSiteCarpExcelBtn')) {
      $('expSiteCarpExcelBtn').addEventListener('click', () => exportReportToExcel('site_carpenter'));
    }
    if ($('expSiteSumExcelBtn')) {
      $('expSiteSumExcelBtn').addEventListener('click', () => exportReportToExcel('site_summary'));
    }
    if ($('expCarpSumExcelBtn')) {
      $('expCarpSumExcelBtn').addEventListener('click', () => exportReportToExcel('carpenter_summary'));
    }
    if ($('expWeeklyExcelBtn')) {
      $('expWeeklyExcelBtn').addEventListener('click', () => exportReportToExcel('weekly_summary'));
    }
    if ($('expPayExcelBtn')) {
      $('expPayExcelBtn').addEventListener('click', () => exportReportToExcel('payment_history'));
    }
    if ($('expAttHistExcelBtn')) {
      $('expAttHistExcelBtn').addEventListener('click', () => exportReportToExcel('attendance_history'));
    }
    if ($('skSiteSelect')) {
      $('skSiteSelect').addEventListener('change', () => {
        const s = findSite($('skSiteSelect').value);
        if (s && $('skClientName') && !$('skClientName').value.trim()) {
          $('skClientName').value = s.name || '';
        }
      });
    }

    if ($('designSketchForm')) {
      $('designSketchForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const file = $('skFileInput')?.files?.[0];
        const clientName = $('skClientName')?.value.trim();
        const workName = $('skWorkName')?.value.trim();
        if (!file || !clientName || !workName) return;
        try {
          const res = await readSketchFile(file);
          if (!Array.isArray(state.designSketches)) state.designSketches = [];
          state.designSketches.push({
            id: uid(),
            siteId: $('skSiteSelect') ? $('skSiteSelect').value : '',
            clientName,
            workName,
            fileName: file.name,
            mimeType: res.mimeType,
            fileKind: res.fileKind,
            note: $('skNote') ? $('skNote').value.trim() : '',
            date: todayISO(),
            imageDataUrl: res.dataUrl,
            createdAt: new Date().toISOString()
          });
          $('skWorkName').value = '';
          $('skFileInput').value = '';
          if ($('skNote')) $('skNote').value = '';
          saveData();
          renderDesignSketches();
          showToast('Sketch / Plan file saved!');
        } catch (err) {
          showToast('Could not read uploaded file.');
        }
      });
    }

    ['skFilterSite', 'skFilterClient'].forEach((id) => {
      if ($(id)) $(id).addEventListener('change', renderDesignSketches);
    });
    if ($('skFilterSearch')) {
      $('skFilterSearch').addEventListener('input', renderDesignSketches);
    }

    if ($('designSketchesWrap')) {
      $('designSketchesWrap').addEventListener('click', (e) => {
        const openBrowserBtn = e.target.closest('[data-open-browser-sketch]');
        if (openBrowserBtn) {
          const sk = (state.designSketches || []).find((x) => x.id === openBrowserBtn.dataset.openBrowserSketch);
          if (!sk) return;
          openSketchInBrowser(sk);
          return;
        }
        const viewBtn = e.target.closest('[data-view-sketch]');
        if (viewBtn) {
          const sk = (state.designSketches || []).find((x) => x.id === viewBtn.dataset.viewSketch);
          if (!sk) return;
          const sName = findSite(sk.siteId)?.name || 'General';
          const isPdf = sk.fileKind === 'pdf' || (sk.imageDataUrl || '').startsWith('data:application/pdf');
          const isImg = sk.fileKind === 'image' || (sk.imageDataUrl || '').startsWith('data:image/');
          const blobUrl = dataUrlToBlobUrl(sk.imageDataUrl);
          $('sketchViewerTitle').textContent = `📐 ${sk.workName} — ${sk.clientName}`;
          $('sketchViewerBody').innerHTML = `
            <p class="helper-text" style="margin-bottom:10px;">
              Site: <strong>${esc(sName)}</strong> • Client: <strong>${esc(sk.clientName)}</strong> • Date: <strong>${esc(fmtDate(sk.date))}</strong>
              ${sk.fileName ? ` • File: <strong>${esc(sk.fileName)}</strong>` : ''}
              ${sk.note ? `<br>Note: ${esc(sk.note)}` : ''}
            </p>
            <div class="btn-row" style="margin-bottom:10px;">
              <a href="${blobUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">🌐 Open Directly in Browser</a>
              <a href="${blobUrl}" download="${esc(sk.fileName || sk.workName)}" class="btn btn-success btn-sm">📥 Download File</a>
            </div>
            ${
              isImg
                ? `<img src="${sk.imageDataUrl}" alt="${esc(sk.workName)}" style="width:100%;max-height:68vh;object-fit:contain;border-radius:10px;border:1px solid #e2e8f0;background:#f8fafc;" />`
                : isPdf
                  ? `<iframe src="${blobUrl}" style="width:100%;height:68vh;border:1px solid #e2e8f0;border-radius:10px;background:#fff;"></iframe>`
                  : `<div class="empty-state">Preview not supported for this file type. Click <strong>🌐 Open Directly in Browser</strong> or <strong>📥 Download File</strong> above.</div>`
            }
          `;
          $('sketchViewerModal').classList.add('open');
          return;
        }
        const delBtn = e.target.closest('[data-del-sketch]');
        if (delBtn) {
          if (!confirm('Delete this design sketch / file?')) return;
          state.designSketches = (state.designSketches || []).filter((x) => x.id !== delBtn.dataset.delSketch);
          saveData();
          renderDesignSketches();
          showToast('Design sketch / file deleted.');
        }
      });
    }

    if ($('closeSketchViewerBtn')) {
      $('closeSketchViewerBtn').addEventListener('click', () => $('sketchViewerModal').classList.remove('open'));
    }
    if ($('sketchViewerModal')) {
      $('sketchViewerModal').addEventListener('click', (e) => {
        if (e.target === $('sketchViewerModal')) $('sketchViewerModal').classList.remove('open');
      });
    }

    if ($('expInvoicesExcelBtn')) {
      $('expInvoicesExcelBtn').addEventListener('click', () => exportReportToExcel('invoices'));
    }

    // Material Management Events (Checklist Tick + Qty, Add New, Edit Qty, Import Excel/Google Sheet)
    if ($('matChecklistSearch')) {
      $('matChecklistSearch').addEventListener('input', renderMaterialChecklist);
    }

    if ($('matChecklistWrap')) {
      $('matChecklistWrap').addEventListener('input', (e) => {
        if (!e.target.classList.contains('mat-chk-qty')) return;
        const row = e.target.closest('tr[data-chk-idx]');
        if (!row) return;
        const cb = row.querySelector('.mat-chk-cb');
        if (cb && num(e.target.value) > 0) cb.checked = true;
      });
    }

    if ($('matSubmitCheckedBtn')) {
      $('matSubmitCheckedBtn').addEventListener('click', () => {
        const siteId = $('matSiteSelect') ? $('matSiteSelect').value : '';
        if (!siteId) {
          showToast('Please select a Client / Site first.');
          return;
        }
        const date = $('matDate')?.value || todayISO();
        const status = $('matStatus')?.value || 'Requested';
        const indentNo = getIndentNo(date, siteId);
        const rows = document.querySelectorAll('#matChecklistWrap tr[data-chk-idx]');
        let added = 0;

        if (!Array.isArray(state.materialRequests)) state.materialRequests = [];
        rows.forEach((tr) => {
          const cb = tr.querySelector('.mat-chk-cb');
          const qtyEl = tr.querySelector('.mat-chk-qty');
          const noteEl = tr.querySelector('.mat-chk-note');
          if (!cb || !cb.checked) return;
          const qty = num(qtyEl?.value);
          if (qty <= 0) return;
          const idx = Number(tr.dataset.chkIdx);
          const m = (state.savedMaterials || [])[idx];
          if (!m) return;
          state.materialRequests.push({
            id: uid(),
            indentNo,
            siteId,
            date,
            name: m.name,
            spec: m.spec || '',
            unit: m.unit || 'Nos',
            qty,
            status,
            note: noteEl ? noteEl.value.trim() : '',
            createdAt: new Date().toISOString()
          });
          added += 1;
        });

        if (added === 0) {
          showToast('Tick at least one material and enter Qty > 0.');
          return;
        }
        if ($('matIndentDate')) $('matIndentDate').value = date;
        saveData();
        renderAll();
        showToast(`Added ${added} material(s) to ${indentNo}.`);
      });
    }

    if ($('materialForm')) {
      $('materialForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const name = $('matName').value.trim();
        if (!name) return;
        const spec = $('matSpec').value.trim();
        const unit = $('matUnit').value || 'Nos';
        rememberMaterial({ name, spec, unit });

        const siteId = $('matSiteSelect') ? $('matSiteSelect').value : '';
        const qty = num($('matQty').value);
        const date = $('matDate')?.value || todayISO();
        const status = $('matStatus')?.value || 'Requested';
        const note = $('matNote').value.trim();

        let msg = `"${name}" saved to checklist.`;
        if (qty > 0 && siteId) {
          if (!Array.isArray(state.materialRequests)) state.materialRequests = [];
          const indentNo = getIndentNo(date, siteId);
          state.materialRequests.push({
            id: uid(),
            indentNo,
            siteId,
            date,
            name,
            spec,
            unit,
            qty,
            status,
            note,
            createdAt: new Date().toISOString()
          });
          if ($('matIndentDate')) $('matIndentDate').value = date;
          msg = `Saved & requested ${name} (${indentNo}).`;
        } else if (qty > 0 && !siteId) {
          msg = `"${name}" saved to checklist. Select a Site to request Qty.`;
        }

        $('matName').value = '';
        $('matSpec').value = '';
        $('matQty').value = '';
        $('matNote').value = '';
        saveData();
        renderAll();
        showToast(msg);
      });
    }

    // Import Materials from Excel / CSV / Google Sheet
    if ($('matImportOpenBtn')) {
      $('matImportOpenBtn').addEventListener('click', () => {
        $('importMaterialsModal').classList.add('open');
      });
    }
    if ($('closeImportMatBtn')) {
      $('closeImportMatBtn').addEventListener('click', () => {
        $('importMaterialsModal').classList.remove('open');
      });
    }
    if ($('importMaterialsModal')) {
      $('importMaterialsModal').addEventListener('click', (e) => {
        if (e.target === $('importMaterialsModal')) $('importMaterialsModal').classList.remove('open');
      });
    }
    if ($('impMatFile')) {
      $('impMatFile').addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          $('impMatText').value = String(reader.result || '');
          showToast('File loaded! Click Import Materials.');
        };
        reader.readAsText(file);
        e.target.value = '';
      });
    }
    if ($('impMatFetchUrlBtn')) {
      $('impMatFetchUrlBtn').addEventListener('click', async () => {
        const url = ($('impMatSheetUrl').value || '').trim();
        if (!url) {
          showToast('Paste a Google Sheet CSV URL first.');
          return;
        }
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          $('impMatText').value = await res.text();
          showToast('Google Sheet loaded! Click Import Materials.');
        } catch (err) {
          showToast('Could not fetch URL. Make sure sheet is published as CSV, or copy-paste rows below.');
        }
      });
    }
    if ($('impMatRunBtn')) {
      $('impMatRunBtn').addEventListener('click', () => {
        const raw = $('impMatText').value;
        const parsed = parseImportMaterialsText(raw);
        if (parsed.length === 0) {
          showToast('No valid material rows found.');
          return;
        }
        const targetSite = $('impMatSite').value;
        const date = $('matDate')?.value || todayISO();
        const indentNo = targetSite ? getIndentNo(date, targetSite) : '';
        let reqCount = 0;
        if (!Array.isArray(state.materialRequests)) state.materialRequests = [];

        parsed.forEach((p) => {
          rememberMaterial({ name: p.name, spec: p.spec, unit: p.unit });
          if (targetSite && p.qty > 0) {
            state.materialRequests.push({
              id: uid(),
              indentNo,
              siteId: targetSite,
              date,
              name: p.name,
              spec: p.spec,
              unit: p.unit,
              qty: p.qty,
              status: 'Requested',
              note: 'Imported',
              createdAt: new Date().toISOString()
            });
            reqCount += 1;
          }
        });

        $('impMatText').value = '';
        $('importMaterialsModal').classList.remove('open');
        saveData();
        renderAll();
        showToast(
          reqCount
            ? `Imported ${parsed.length} materials & requested ${reqCount} for site.`
            : `Imported ${parsed.length} materials into Saved List!`
        );
      });
    }

    ['matFilterDate', 'matFilterSite', 'matFilterStatus'].forEach((id) => {
      if ($(id)) $(id).addEventListener('change', renderMaterials);
    });
    if ($('matFilterSearch')) {
      $('matFilterSearch').addEventListener('input', renderMaterials);
    }

    ['matIndentDate', 'matIndentSite'].forEach((id) => {
      if ($(id)) $(id).addEventListener('change', renderMaterialIndent);
    });

    if ($('matIndentPdfBtn')) {
      $('matIndentPdfBtn').addEventListener('click', () => {
        const list = getIndentMaterials();
        const iDate = $('matIndentDate') ? $('matIndentDate').value : todayISO();
        const iSite = $('matIndentSite') ? $('matIndentSite').value : '';
        const siteLabel = iSite ? findSite(iSite)?.name || 'Site' : 'All Sites';
        const indentCode = getIndentNo(iDate, iSite);
        const blob = buildMaterialPdfBytes(list, `${indentCode} | ${fmtDate(iDate)} | ${siteLabel}`);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `supplier-indent-${iDate || todayISO()}.pdf`;
        a.click();
        URL.revokeObjectURL(a.href);
        showToast('Supplier Indent PDF downloaded!');
      });
    }

    if ($('matIndentSharePdfBtn')) {
      $('matIndentSharePdfBtn').addEventListener('click', async () => {
        const list = getIndentMaterials();
        const iDate = $('matIndentDate') ? $('matIndentDate').value : todayISO();
        const iSite = $('matIndentSite') ? $('matIndentSite').value : '';
        const siteLabel = iSite ? findSite(iSite)?.name || 'Site' : 'All Sites';
        const indentCode = getIndentNo(iDate, iSite);
        const blob = buildMaterialPdfBytes(list, `${indentCode} | ${fmtDate(iDate)} | ${siteLabel}`);
        const text = `*MATERIAL INDENT: ${indentCode}* (${fmtDate(iDate)})`;
        await sharePdfToWhatsAppOrDownload(blob, `supplier-indent-${iDate || todayISO()}.pdf`, text);
      });
    }

    if ($('matIndentExcelBtn')) {
      $('matIndentExcelBtn').addEventListener('click', () => {
        const list = getIndentMaterials();
        const iDate = $('matIndentDate') ? $('matIndentDate').value : todayISO();
        const iSite = $('matIndentSite') ? $('matIndentSite').value : '';
        const indentCode = getIndentNo(iDate, iSite);
        downloadExcelWorkbook(
          `supplier-indent-${iDate || todayISO()}.xls`,
          [buildMaterialsSheet(list, `Supplier Material Indent - ${indentCode} (${fmtDate(iDate)})`)]
        );
        showToast(`Indent Excel downloaded: ${indentCode}`);
      });
    }

    if ($('matIndentWhatsappBtn')) {
      $('matIndentWhatsappBtn').addEventListener('click', () => {
        const list = getIndentMaterials();
        if (!list.length) {
          showToast('No items for selected date.');
          return;
        }
        const iDate = $('matIndentDate') ? $('matIndentDate').value : todayISO();
        const iSite = $('matIndentSite') ? $('matIndentSite').value : '';
        const indentCode = getIndentNo(iDate, iSite);
        const lines = [
          `*MATERIAL INDENT: ${indentCode}*`,
          `From: Vinod Monteiro (8123612333)`,
          `Date: ${fmtDate(iDate)}`,
          '',
          ...list.map(
            (m, i) =>
              `${i + 1}. ${m.name}${m.spec ? ` (${m.spec})` : ''} - ${num(m.qty)} ${m.unit || 'Nos'} [${findSite(m.siteId)?.name || 'Site'}]`
          )
        ];
        openWhatsApp(lines.join('\n'));
      });
    }

    if ($('matIndentCopyBtn')) {
      $('matIndentCopyBtn').addEventListener('click', async () => {
        const list = getIndentMaterials();
        if (!list.length) {
          showToast('No items for selected date.');
          return;
        }
        const iDate = $('matIndentDate') ? $('matIndentDate').value : todayISO();
        const iSite = $('matIndentSite') ? $('matIndentSite').value : '';
        const indentCode = getIndentNo(iDate, iSite);
        const lines = [
          `*MATERIAL INDENT: ${indentCode}*`,
          `Date: ${fmtDate(iDate)}`,
          ...list.map(
            (m, i) =>
              `${i + 1}. ${m.name}${m.spec ? ` (${m.spec})` : ''} - ${num(m.qty)} ${m.unit || 'Nos'} [${findSite(m.siteId)?.name || 'Site'}]`
          )
        ];
        try {
          await navigator.clipboard.writeText(lines.join('\n'));
          showToast('Indent copied! Ready to paste in WhatsApp.');
        } catch {
          prompt('Copy Supplier Indent:', lines.join('\n'));
        }
      });
    }

    if ($('matLiveStockWrap')) {
      $('matLiveStockWrap').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-mark-mat-used]');
        if (!btn) return;
        const item = (state.materialRequests || []).find((m) => m.id === btn.dataset.markMatUsed);
        if (!item) return;
        item.status = 'Used';
        saveData();
        renderAll();
        showToast(`${item.name} marked Used & removed from Live Stock.`);
      });
    }

    if ($('materialListWrap')) {
      $('materialListWrap').addEventListener('change', (e) => {
        const sel = e.target.closest('.mat-row-status');
        if (!sel) return;
        const item = (state.materialRequests || []).find((m) => m.id === sel.dataset.matId);
        if (!item) return;
        item.status = sel.value;
        saveData();
        renderMaterials();
        showToast('Material status updated.');
      });

      $('materialListWrap').addEventListener('click', (e) => {
        const editBtn = e.target.closest('[data-edit-mat]');
        if (editBtn) {
          openEditMaterialModal(editBtn.dataset.editMat);
          return;
        }
        const delBtn = e.target.closest('[data-del-mat]');
        if (!delBtn) return;
        state.materialRequests = (state.materialRequests || []).filter((m) => m.id !== delBtn.dataset.delMat);
        saveData();
        renderAll();
        showToast('Material request deleted.');
      });
    }

    if ($('cancelEditMatBtn')) {
      $('cancelEditMatBtn').addEventListener('click', () => $('editMaterialModal').classList.remove('open'));
    }
    if ($('editMaterialModal')) {
      $('editMaterialModal').addEventListener('click', (e) => {
        if (e.target === $('editMaterialModal')) $('editMaterialModal').classList.remove('open');
      });
    }
    if ($('editMaterialForm')) {
      $('editMaterialForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const id = $('emId').value;
        const m = (state.materialRequests || []).find((x) => x.id === id);
        if (!m) return;
        m.date = $('emDate').value || m.date;
        m.siteId = $('emSite').value || m.siteId;
        m.name = $('emName').value.trim() || m.name;
        m.spec = $('emSpec').value.trim();
        m.qty = num($('emQty').value);
        m.unit = $('emUnit').value || 'Nos';
        m.status = $('emStatus').value || 'Requested';
        m.note = $('emNote').value.trim();
        rememberMaterial({ name: m.name, spec: m.spec, unit: m.unit });
        $('editMaterialModal').classList.remove('open');
        saveData();
        renderAll();
        showToast('Material request updated.');
      });
    }

    if ($('matDownloadExcelBtn')) {
      $('matDownloadExcelBtn').addEventListener('click', () => exportReportToExcel('materials'));
    }

    if ($('matDownloadPdfBtn')) {
      $('matDownloadPdfBtn').addEventListener('click', () => {
        const list = getFilteredMaterials();
        const fSite = $('matFilterSite') ? $('matFilterSite').value : '';
        const siteLabel = fSite ? findSite(fSite)?.name || 'Site' : 'All Sites';
        const blob = buildMaterialPdfBytes(list, siteLabel);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `material-stock-list-${todayISO()}.pdf`;
        a.click();
        URL.revokeObjectURL(a.href);
        showToast('Material PDF downloaded!');
      });
    }

    if ($('matManageSavedBtn')) {
      $('matManageSavedBtn').addEventListener('click', () => {
        renderSavedMaterialsModal();
        $('savedMaterialsModal').classList.add('open');
      });
    }
    if ($('closeSavedMaterialsBtn')) {
      $('closeSavedMaterialsBtn').addEventListener('click', () => {
        $('savedMaterialsModal').classList.remove('open');
      });
    }
    if ($('savedMaterialsModal')) {
      $('savedMaterialsModal').addEventListener('click', (e) => {
        if (e.target === $('savedMaterialsModal')) $('savedMaterialsModal').classList.remove('open');
      });
    }
    if ($('savedMaterialsModalList')) {
      $('savedMaterialsModalList').addEventListener('click', (e) => {
        const saveBtn = e.target.closest('[data-save-sm]');
        if (saveBtn) {
          const idx = Number(saveBtn.dataset.saveSm);
          const card = saveBtn.closest('[data-sm-idx]');
          const item = (state.savedMaterials || [])[idx];
          if (!item || !card) return;
          const name = card.querySelector('.sm-name').value.trim();
          if (!name) return;
          item.name = name;
          item.spec = card.querySelector('.sm-spec').value.trim();
          item.unit = card.querySelector('.sm-unit').value || 'Nos';
          saveData();
          renderSavedMaterialsCatalog();
          renderMaterialChecklist();
          showToast('Saved material updated.');
          return;
        }
        const delBtn = e.target.closest('[data-del-sm]');
        if (delBtn) {
          const idx = Number(delBtn.dataset.delSm);
          state.savedMaterials.splice(idx, 1);
          saveData();
          renderSavedMaterialsCatalog();
          renderMaterialChecklist();
          renderSavedMaterialsModal();
          showToast('Saved material removed.');
        }
      });
    }
  }

  // --- Excel Export Engine (SpreadsheetML 2003 .xls, Multi-Sheet, Offline) ---
  function xmlEsc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function sanitizeSheetName(name) {
    return String(name || 'Sheet')
      .replace(/[\\/?*[\]:]/g, ' ')
      .trim()
      .slice(0, 31) || 'Sheet';
  }

  function buildExcelSheetXml({ name, title, subtitle, headers, rows, totalRow, colWidths }) {
    const safeName = sanitizeSheetName(name);
    const colsXml = (colWidths || headers.map(() => 120))
      .map((w) => `<Column ss:AutoFitWidth="0" ss:Width="${w}"/>`)
      .join('');

    const renderCell = (val, styleId) => {
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<Cell ss:StyleID="${styleId || 'sNum'}"><Data ss:Type="Number">${val}</Data></Cell>`;
      }
      return `<Cell ss:StyleID="${styleId || 'sCell'}"><Data ss:Type="String">${xmlEsc(val)}</Data></Cell>`;
    };

    const titleRowXml = title
      ? `<Row ss:Height="24"><Cell ss:StyleID="sTitle"><Data ss:Type="String">${xmlEsc(title)}</Data></Cell></Row>`
      : '';
    const subRowXml = subtitle
      ? `<Row ss:Height="18"><Cell ss:StyleID="sSub"><Data ss:Type="String">${xmlEsc(subtitle)}</Data></Cell></Row>`
      : '';

    const headerRowXml = `<Row ss:Height="22">${headers
      .map((h) => `<Cell ss:StyleID="sHeader"><Data ss:Type="String">${xmlEsc(h)}</Data></Cell>`)
      .join('')}</Row>`;

    const dataRowsXml =
      rows.length > 0
        ? rows
            .map(
              (r) =>
                `<Row ss:Height="19">${r
                  .map((v) => renderCell(v, typeof v === 'number' ? 'sNum' : 'sCell'))
                  .join('')}</Row>`
            )
            .join('')
        : `<Row ss:Height="19"><Cell ss:StyleID="sSub"><Data ss:Type="String">No records available</Data></Cell></Row>`;

    const totalRowXml = totalRow
      ? `<Row ss:Height="21">${totalRow
          .map((v) => renderCell(v, typeof v === 'number' ? 'sTotalNum' : 'sTotal'))
          .join('')}</Row>`
      : '';

    return `<Worksheet ss:Name="${xmlEsc(safeName)}">
      <Table>
        ${colsXml}
        ${titleRowXml}
        ${subRowXml}
        ${headerRowXml}
        ${dataRowsXml}
        ${totalRowXml}
      </Table>
    </Worksheet>`;
  }

  function downloadExcelWorkbook(filename, sheets) {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Alignment ss:Vertical="Center"/>
      <Font ss:FontName="Calibri" ss:Size="10" ss:Color="#0F172A"/>
    </Style>
    <Style ss:ID="sTitle">
      <Font ss:FontName="Calibri" ss:Size="13" ss:Bold="1" ss:Color="#1E3A5F"/>
    </Style>
    <Style ss:ID="sSub">
      <Font ss:FontName="Calibri" ss:Size="9" ss:Italic="1" ss:Color="#475569"/>
    </Style>
    <Style ss:ID="sHeader">
      <Alignment ss:Vertical="Center" ss:WrapText="1"/>
      <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#1E3A5F" ss:Pattern="Solid"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#0F172A"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#334155"/>
      </Borders>
    </Style>
    <Style ss:ID="sCell">
      <Alignment ss:Vertical="Center"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
      </Borders>
    </Style>
    <Style ss:ID="sNum">
      <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
      <NumberFormat ss:Format="#,##0.##"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/>
      </Borders>
    </Style>
    <Style ss:ID="sTotal">
      <Alignment ss:Vertical="Center"/>
      <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#0F172A"/>
      <Interior ss:Color="#F1F5F9" ss:Pattern="Solid"/>
      <Borders>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#94A3B8"/>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#1E3A5F"/>
      </Borders>
    </Style>
    <Style ss:ID="sTotalNum">
      <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
      <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#0F172A"/>
      <Interior ss:Color="#F1F5F9" ss:Pattern="Solid"/>
      <NumberFormat ss:Format="#,##0.##"/>
      <Borders>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#94A3B8"/>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#1E3A5F"/>
      </Borders>
    </Style>
  </Styles>
  ${sheets.map(buildExcelSheetXml).join('\n  ')}
</Workbook>`;

    const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function buildOverviewKpiSheet() {
    const carpSummaries = getCarpenterSummaries();
    const siteSummaries = getSiteSummaries();
    const totalEarned = carpSummaries.reduce((s, r) => s + r.totalEarned, 0);
    const totalPaid = carpSummaries.reduce((s, r) => s + r.totalPaid + r.totalAdvance, 0);
    const totalNet = carpSummaries.reduce((s, r) => s + r.netBalance, 0);
    const totalClientAdv = siteSummaries.reduce((s, r) => s + r.advancesReceived, 0);
    const totalSiteCost = siteSummaries.reduce((s, r) => s + r.laborCost, 0);

    return {
      name: 'Summary KPIs',
      title: 'Carpenter Ledger Pro - Complete Summary',
      subtitle: `Generated on ${fmtDate(todayISO())} | Active PIN: ${activePin}`,
      headers: ['Metric', 'Value'],
      colWidths: [220, 140],
      rows: [
        ['Total Carpenters', state.carpenters.length],
        ['Total Clients / Sites', state.sites.length],
        ['Total Attendance Entries', state.attendance.length],
        ['Total Wages Earned (Rs.)', totalEarned],
        ['Total Paid & Advances (Rs.)', totalPaid],
        ['Net Balance Due to Carpenters (Rs.)', totalNet],
        ['Client Advances Received (Rs.)', totalClientAdv],
        ['Site Labor Cost (Rs.)', totalSiteCost],
        ['Saved Invoices Count', (state.invoices || []).length]
      ]
    };
  }

  function buildFilteredAttendanceSheet() {
    const fSite = $('repFilterSite') ? $('repFilterSite').value : '';
    const fCarp = $('repFilterCarp') ? $('repFilterCarp').value : '';
    const fStart = $('repStart') ? $('repStart').value : '';
    const fEnd = $('repEnd') ? $('repEnd').value : '';

    const filtered = state.attendance.filter((a) => {
      if (fSite && a.siteId !== fSite) return false;
      if (fCarp && a.carpenterId !== fCarp) return false;
      if (fStart && a.date < fStart) return false;
      if (fEnd && a.date > fEnd) return false;
      return true;
    });

    const groups = new Map();
    filtered.forEach((a) => {
      const key = `${a.siteId || ''}__${a.carpenterId}`;
      if (!groups.has(key)) {
        groups.set(key, {
          siteName: findSite(a.siteId)?.name || 'Unassigned Site',
          carpName: findCarpenter(a.carpenterId)?.name || 'Deleted Carpenter',
          days: 0,
          fullOtCount: 0,
          halfOtCount: 0,
          otAmount: 0,
          earned: 0
        });
      }
      const g = groups.get(key);
      g.days += a.status === 'P' ? 1 : a.status === 'H' ? 0.5 : 0;
      if (a.otMode === 'full') g.fullOtCount += 1;
      else if (a.otMode === 'half') g.halfOtCount += 1;
      g.otAmount += num(a.overtime);
      g.earned += num(a.earned);
    });

    const list = [...groups.values()].sort((a, b) => a.siteName.localeCompare(b.siteName));
    const totDays = list.reduce((s, r) => s + r.days, 0);
    const totFull = list.reduce((s, r) => s + r.fullOtCount, 0);
    const totHalf = list.reduce((s, r) => s + r.halfOtCount, 0);
    const totOt = list.reduce((s, r) => s + r.otAmount, 0);
    const totEarned = list.reduce((s, r) => s + r.earned, 0);

    const filterDesc = [
      fSite ? `Site: ${findSite(fSite)?.name || fSite}` : 'All Sites',
      fCarp ? `Carpenter: ${findCarpenter(fCarp)?.name || fCarp}` : 'All Carpenters',
      fStart || fEnd ? `Dates: ${fStart ? fmtDate(fStart) : '...'} to ${fEnd ? fmtDate(fEnd) : '...'}` : 'All Dates'
    ].join(' | ');

    return {
      name: 'Site & Carpenter Report',
      title: 'Site-Wise & Carpenter-Wise Attendance Report',
      subtitle: filterDesc,
      headers: ['Client / Site', 'Carpenter', 'Days Worked', 'Full OT Count', 'Half OT Count', 'OT Amount (Rs.)', 'Total Earned (Rs.)'],
      colWidths: [170, 150, 90, 90, 90, 110, 120],
      rows: list.map((r) => [r.siteName, r.carpName, r.days, r.fullOtCount, r.halfOtCount, r.otAmount, r.earned]),
      totalRow: list.length ? ['Grand Total', '', totDays, totFull, totHalf, totOt, totEarned] : null
    };
  }

  function buildSiteSummarySheet() {
    const siteSummaries = getSiteSummaries();
    let totDays = 0;
    let totOt = 0;
    let totLabor = 0;
    let totAdv = 0;
    let totBal = 0;

    const rows = siteSummaries.map((s) => {
      const sAtt = state.attendance.filter((a) => a.siteId === s.site.id);
      const sDays = sAtt.reduce((sum, a) => sum + (a.status === 'P' ? 1 : a.status === 'H' ? 0.5 : 0), 0);
      const sOt = sAtt.reduce((sum, a) => sum + num(a.overtime), 0);
      totDays += sDays;
      totOt += sOt;
      totLabor += s.laborCost;
      totAdv += s.advancesReceived;
      totBal += s.balance;
      return [s.site.name, s.site.contactPerson || '', s.site.phone || '', sDays, sOt, s.laborCost, s.advancesReceived, s.balance];
    });

    return {
      name: 'Site Summary',
      title: 'Site-Wise Attendance & Account Summary',
      subtitle: `Generated on ${fmtDate(todayISO())}`,
      headers: ['Client / Site', 'Contact Person', 'Phone', 'Work Days', 'OT Amount (Rs.)', 'Labor Cost (Rs.)', 'Advances Received (Rs.)', 'Balance (Rs.)'],
      colWidths: [170, 120, 100, 85, 110, 110, 130, 110],
      rows,
      totalRow: rows.length ? ['Grand Total', '', '', totDays, totOt, totLabor, totAdv, totBal] : null
    };
  }

  function buildCarpenterSummarySheet() {
    const summaries = getCarpenterSummaries();
    let totDays = 0;
    let totOt = 0;
    let totEarned = 0;
    let totPaid = 0;
    let totAdv = 0;
    let totNet = 0;

    const rows = summaries.map((r) => {
      totDays += r.workDays;
      totOt += r.otTotal;
      totEarned += r.totalEarned;
      totPaid += r.totalPaid;
      totAdv += r.totalAdvance;
      totNet += r.netBalance;
      return [r.carpenter.name, r.carpenter.phone || '', num(r.carpenter.dailyRate), r.workDays, r.otTotal, r.totalEarned, r.totalPaid, r.totalAdvance, r.netBalance];
    });

    return {
      name: 'Carpenter Financial',
      title: 'Carpenter-Wise Attendance & Financial Summary',
      subtitle: `Generated on ${fmtDate(todayISO())}`,
      headers: ['Carpenter', 'Phone', 'Daily Rate (Rs.)', 'Work Days', 'OT / Extra (Rs.)', 'Total Earned (Rs.)', 'Paid (Rs.)', 'Advance (Rs.)', 'Net Balance (Rs.)'],
      colWidths: [150, 100, 100, 85, 110, 115, 100, 100, 115],
      rows,
      totalRow: rows.length ? ['Grand Total', '', '', totDays, totOt, totEarned, totPaid, totAdv, totNet] : null
    };
  }

  function buildWeeklySummarySheet() {
    const start = $('weekStart') ? $('weekStart').value : '';
    const end = $('weekEnd') ? $('weekEnd').value : '';
    let totDays = 0;
    let totEarn = 0;

    const rows = state.carpenters.map((c) => {
      const entries = state.attendance.filter(
        (a) => a.carpenterId === c.id && (!start || a.date >= start) && (!end || a.date <= end)
      );
      const days = entries.reduce((s, a) => s + (a.status === 'P' ? 1 : a.status === 'H' ? 0.5 : 0), 0);
      const earnings = entries.reduce((s, a) => s + num(a.earned), 0);
      totDays += days;
      totEarn += earnings;
      return [c.name, num(c.dailyRate), days, earnings];
    });

    return {
      name: 'Weekly Wages',
      title: 'Weekly Attendance & Wage Summary',
      subtitle: `Period: ${start ? fmtDate(start) : 'Start'} to ${end ? fmtDate(end) : 'End'}`,
      headers: ['Carpenter', 'Daily Rate (Rs.)', 'Days Worked', 'Weekly Earnings (Rs.)'],
      colWidths: [170, 110, 100, 130],
      rows,
      totalRow: rows.length ? ['Total', '', totDays, totEarn] : null
    };
  }

  function buildAttendanceHistorySheet() {
    const query = ($('attFilterSearch')?.value || '').trim().toLowerCase();
    let entries = [...state.attendance].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (query) {
      entries = entries.filter((a) => {
        const cName = (findCarpenter(a.carpenterId)?.name || '').toLowerCase();
        const sName = (findSite(a.siteId)?.name || '').toLowerCase();
        return cName.includes(query) || sName.includes(query) || (a.date || '').includes(query);
      });
    }

    let totOt = 0;
    let totExtra = 0;
    let totEarned = 0;
    const rows = entries.map((a) => {
      const cName = findCarpenter(a.carpenterId)?.name || 'Deleted Carpenter';
      const sName = findSite(a.siteId)?.name || 'Unassigned';
      const statusLabel = a.status === 'P' ? 'Present' : a.status === 'H' ? 'Half Day' : 'Absent';
      const otLabel = a.otMode === 'full' ? 'Full OT' : a.otMode === 'half' ? 'Half OT' : 'No OT';
      const otAmt = num(a.overtime);
      const extraAmt = num(a.extraAmount);
      const earned = num(a.earned);
      totOt += otAmt;
      totExtra += extraAmt;
      totEarned += earned;
      return [fmtDate(a.date || ''), cName, statusLabel, otLabel, otAmt, extraAmt, sName, earned];
    });

    return {
      name: 'Attendance History',
      title: 'Saved Attendance History',
      subtitle: query ? `Filtered by: "${query}"` : `All Saved Records (${rows.length})`,
      headers: ['Date', 'Carpenter', 'Status', 'OT Type', 'OT Amount (Rs.)', 'Additional (Rs.)', 'Client / Site', 'Earned (Rs.)'],
      colWidths: [95, 145, 85, 85, 105, 105, 165, 110],
      rows,
      totalRow: rows.length ? ['Total', '', '', '', totOt, totExtra, '', totEarned] : null
    };
  }

  function buildPaymentHistorySheet() {
    const allTx = [
      ...state.wagePayments.map((p) => ({ ...p, kind: 'Wage Paid', name: findCarpenter(p.carpenterId)?.name || 'Deleted Carpenter' })),
      ...state.carpenterAdvances.map((a) => ({ ...a, kind: 'Carp. Advance', name: findCarpenter(a.carpenterId)?.name || 'Deleted Carpenter' })),
      ...state.clientAdvances.map((ca) => ({ ...ca, kind: 'Client Advance', name: findSite(ca.siteId)?.name || 'Deleted Site' }))
    ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    let totAmt = 0;
    const rows = allTx.map((tx) => {
      const amt = num(tx.amount);
      totAmt += amt;
      return [fmtDate(tx.date || ''), tx.name, tx.kind, amt, tx.receivedBy || '', tx.receivedFrom || '', tx.careOf || '', tx.note || ''];
    });

    return {
      name: 'Payments & Advances',
      title: 'All Payments & Advances History',
      subtitle: `Generated on ${fmtDate(todayISO())}`,
      headers: ['Date', 'Carpenter / Site', 'Type', 'Amount (Rs.)', 'Received By', 'Received From', 'C/o', 'Note'],
      colWidths: [95, 150, 105, 110, 110, 110, 110, 160],
      rows,
      totalRow: rows.length ? ['Total', '', '', totAmt, '', '', '', ''] : null
    };
  }

  function buildInvoicesSheet() {
    const list = [...(state.invoices || [])].sort((a, b) => (b.invDate || '').localeCompare(a.invDate || ''));
    let totSub = 0;
    let totAdv = 0;
    let totBal = 0;

    const rows = list.map((inv) => {
      const sub = num(inv.subtotal);
      const adv = num(inv.advancePaid);
      const bal = num(inv.balanceDue);
      if (isActualInvoice(inv)) {
        totSub += sub;
        totAdv += adv;
        totBal += bal;
      }
      return [
        `${inv.invNumber || ''} (${inv.docType || 'INVOICE'})`,
        fmtDate(inv.invDate || ''),
        inv.clientName || '',
        inv.clientPhone || '',
        (inv.items || []).length,
        sub,
        adv,
        bal
      ];
    });

    return {
      name: 'Saved Invoices',
      title: 'Saved Client Invoices History',
      subtitle: `Generated on ${fmtDate(todayISO())}`,
      headers: ['Invoice #', 'Date', 'Client Name', 'Client Phone', 'Items', 'Subtotal (Rs.)', 'Advance Paid (Rs.)', 'Balance Due (Rs.)'],
      colWidths: [115, 95, 155, 105, 65, 110, 115, 115],
      rows,
      totalRow: rows.length ? ['Total', '', '', '', '', totSub, totAdv, totBal] : null
    };
  }

  function exportReportToExcel(reportKey) {
    const dateTag = todayISO();
    const builders = {
      site_carpenter: {
        file: `site-carpenter-attendance-${dateTag}.xls`,
        sheets: () => [buildFilteredAttendanceSheet()]
      },
      site_summary: {
        file: `site-wise-summary-${dateTag}.xls`,
        sheets: () => [buildSiteSummarySheet()]
      },
      carpenter_summary: {
        file: `carpenter-financial-summary-${dateTag}.xls`,
        sheets: () => [buildCarpenterSummarySheet()]
      },
      weekly_summary: {
        file: `weekly-wage-summary-${dateTag}.xls`,
        sheets: () => [buildWeeklySummarySheet()]
      },
      attendance_history: {
        file: `attendance-history-${dateTag}.xls`,
        sheets: () => [buildAttendanceHistorySheet()]
      },
      payment_history: {
        file: `payment-advance-history-${dateTag}.xls`,
        sheets: () => [buildPaymentHistorySheet()]
      },
      invoices: {
        file: `saved-invoices-${dateTag}.xls`,
        sheets: () => [buildInvoicesSheet()]
      },
      materials: {
        file: `material-stock-list-${dateTag}.xls`,
        sheets: () => [buildMaterialsSheet(), buildMaterialSiteSummarySheet()]
      },
      complete: {
        file: `carpenter-complete-report-${dateTag}.xls`,
        sheets: () => [
          buildOverviewKpiSheet(),
          buildFilteredAttendanceSheet(),
          buildSiteSummarySheet(),
          buildCarpenterSummarySheet(),
          buildWeeklySummarySheet(),
          buildAttendanceHistorySheet(),
          buildPaymentHistorySheet(),
          buildInvoicesSheet(),
          buildMaterialsSheet()
        ]
      }
    };

    const entry = builders[reportKey] || builders.complete;
    downloadExcelWorkbook(entry.file, entry.sheets());
    showToast(`Excel downloaded: ${entry.file}`);
  }

  // --- Material Management & Stock List ---
  const DEFAULT_SAVED_MATERIALS = [
    { name: 'Screw', spec: '8*16', unit: 'Nos' },
    { name: 'Screw', spec: '8*19', unit: 'Nos' },
    { name: 'Screw', spec: '8*25', unit: 'Nos' },
    { name: 'Screw', spec: '8*32', unit: 'Nos' },
    { name: 'Screw', spec: '8*38', unit: 'Nos' },
    { name: 'Screw', spec: '8*50', unit: 'Nos' },
    { name: 'Screw', spec: '10*75', unit: 'Nos' },
    { name: 'Rowel Plug', spec: '6mm', unit: 'Packs' },
    { name: 'Hinges', spec: '0 crank', unit: 'Nos' },
    { name: 'Hinges', spec: '8 crank', unit: 'Nos' },
    { name: 'Oval Bracket', spec: '', unit: 'Sets' },
    { name: 'Drawer Lock', spec: '', unit: 'Nos' },
    { name: 'Slider', spec: '400', unit: 'Nos' },
    { name: 'Handle Screw', spec: '22mm', unit: 'Nos' },
    { name: 'Pro Bond', spec: '500ml', unit: 'Nos' },
    { name: 'Handle Small', spec: '', unit: 'Nos' },
    { name: 'Handle Big', spec: '', unit: 'Nos' },
    { name: 'L Clamp', spec: '', unit: 'Nos' },
    { name: 'Leg', spec: '', unit: 'Nos' },
    { name: 'Tower Bolt', spec: '', unit: 'Nos' },
    { name: 'Wardrobe Lock', spec: '', unit: 'Nos' }
  ];

  function seedDefaultMaterials() {
    if (state.savedMaterialsSeeded === 2) return;
    DEFAULT_SAVED_MATERIALS.forEach((m) => rememberMaterial(m));
    state.savedMaterialsSeeded = 2;
  }

  function getIndentNo(date, siteId) {
    const d = (date || todayISO()).replace(/-/g, '');
    if (!siteId) return `IND-${d}`;
    const sIdx = state.sites.findIndex((s) => s.id === siteId);
    return `IND-${d}-S${sIdx >= 0 ? sIdx + 1 : 1}`;
  }

  function rememberMaterial(mat) {
    const name = String(mat?.name || '').trim();
    const spec = String(mat?.spec || '').trim();
    if (!name) return;
    if (!Array.isArray(state.savedMaterials)) state.savedMaterials = [];
    const existing = state.savedMaterials.find(
      (m) =>
        m.name.toLowerCase() === name.toLowerCase() &&
        String(m.spec || '').trim().toLowerCase() === spec.toLowerCase()
    );
    if (existing) {
      existing.name = name;
      existing.spec = spec;
      existing.unit = mat.unit || 'Nos';
    } else {
      state.savedMaterials.push({
        name,
        spec,
        unit: mat.unit || 'Nos'
      });
    }
  }

  function renderSavedMaterialsCatalog() {
    const list = state.savedMaterials || [];
    const sel = $('matSavedSelect');
    if (sel) {
      sel.innerHTML = ['<option value="">-- Pick Saved Material (or type new) --</option>']
        .concat(
          list.map(
            (m, idx) =>
              `<option value="${idx}">${esc(m.name)}${m.spec ? ` (${esc(m.spec)})` : ''} [${esc(m.unit || 'Nos')}]</option>`
          )
        )
        .join('');
    }
    const dl = $('savedMaterialsDatalist');
    if (dl) {
      dl.innerHTML = list
        .map((m) => `<option value="${esc(m.name)}">${esc(m.spec ? `${m.spec} • ${m.unit}` : m.unit)}</option>`)
        .join('');
    }
  }

  function renderSavedMaterialsModal() {
    const wrap = $('savedMaterialsModalList');
    if (!wrap) return;
    const list = state.savedMaterials || [];
    if (list.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No saved materials yet. Add a material request first and it will save automatically.</div>';
      return;
    }
    wrap.innerHTML = list
      .map(
        (m, idx) => `
      <div class="card" style="padding:12px;margin-bottom:10px;" data-sm-idx="${idx}">
        <div class="form-grid" style="margin-bottom:8px;">
          <div class="form-group">
            <label>Material Name</label>
            <input type="text" class="sm-name" value="${esc(m.name)}" />
          </div>
          <div class="form-group">
            <label>Size / Spec</label>
            <input type="text" class="sm-spec" value="${esc(m.spec || '')}" />
          </div>
          <div class="form-group">
            <label>Unit</label>
            <select class="sm-unit">
              ${['Nos', 'Sets', 'Packs', 'Sheets', 'Sq.ft', 'Boxes', 'Kg', 'Liters', 'Rolls', 'Meters', 'Bags']
                .map((u) => `<option value="${u}" ${m.unit === u ? 'selected' : ''}>${u}</option>`)
                .join('')}
            </select>
          </div>
        </div>
        <div class="btn-row" style="justify-content:flex-end;">
          <button type="button" class="btn btn-primary btn-sm" data-save-sm="${idx}">Save</button>
          <button type="button" class="btn btn-danger btn-sm" data-del-sm="${idx}">Delete</button>
        </div>
      </div>`
      )
      .join('');
  }

  function getFilteredMaterials() {
    const fDate = $('matFilterDate') ? $('matFilterDate').value : '';
    const fSite = $('matFilterSite') ? $('matFilterSite').value : '';
    const fStatus = $('matFilterStatus') ? $('matFilterStatus').value : '';
    const fQuery = ($('matFilterSearch')?.value || '').trim().toLowerCase();
    let list = [...(state.materialRequests || [])].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (fDate) list = list.filter((m) => m.date === fDate);
    if (fSite) list = list.filter((m) => m.siteId === fSite);
    if (fStatus) list = list.filter((m) => m.status === fStatus);
    if (fQuery) {
      list = list.filter((m) => {
        const sName = (findSite(m.siteId)?.name || '').toLowerCase();
        return (
          (m.name || '').toLowerCase().includes(fQuery) ||
          (m.spec || '').toLowerCase().includes(fQuery) ||
          (m.note || '').toLowerCase().includes(fQuery) ||
          (m.indentNo || '').toLowerCase().includes(fQuery) ||
          sName.includes(fQuery)
        );
      });
    }
    return list;
  }

  function getIndentMaterials() {
    const iDate = $('matIndentDate') ? $('matIndentDate').value : '';
    const iSite = $('matIndentSite') ? $('matIndentSite').value : '';
    let list = [...(state.materialRequests || [])];
    if (iDate) list = list.filter((m) => m.date === iDate);
    if (iSite) list = list.filter((m) => m.siteId === iSite);
    return list;
  }

  function renderMaterialIndent() {
    const wrap = $('matIndentPreviewWrap');
    if (!wrap) return;
    const iDate = $('matIndentDate') ? $('matIndentDate').value : '';
    const iSite = $('matIndentSite') ? $('matIndentSite').value : '';
    const list = getIndentMaterials();
    if (list.length === 0) {
      wrap.innerHTML = `<div class="empty-state">No material requests found for ${esc(iDate || 'selected date')}${iSite ? ` (${esc(findSite(iSite)?.name || '')})` : ''}.</div>`;
      return;
    }
    const indentCode = getIndentNo(iDate, iSite);
    wrap.innerHTML = `
      <div style="margin-bottom:8px;font-size:0.88rem;color:#1e3a8a;">
        <strong>Indent #: ${esc(indentCode)}</strong> • Date: <strong>${esc(dayLabel(iDate))}</strong> • Items: <strong>${list.length}</strong>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Indent #</th>
              <th>Site</th>
              <th>Material &amp; Size</th>
              <th>Qty</th>
              <th>Status</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            ${list
              .map(
                (m) => `
              <tr>
                <td><small><strong>${esc(m.indentNo || getIndentNo(m.date, m.siteId))}</strong></small></td>
                <td>${esc(findSite(m.siteId)?.name || 'Site')}</td>
                <td><strong>${esc(m.name)}</strong>${m.spec ? ` (${esc(m.spec)})` : ''}</td>
                <td><strong>${num(m.qty)} ${esc(m.unit || 'Nos')}</strong></td>
                <td>${esc(m.status || 'Requested')}</td>
                <td>${esc(m.note || '—')}</td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderMaterialChecklist() {
    const wrap = $('matChecklistWrap');
    if (!wrap) return;
    const query = ($('matChecklistSearch')?.value || '').trim().toLowerCase();
    const all = state.savedMaterials || [];
    const list = all
      .map((m, idx) => ({ ...m, idx }))
      .filter((m) => {
        if (!query) return true;
        return (
          (m.name || '').toLowerCase().includes(query) ||
          (m.spec || '').toLowerCase().includes(query) ||
          (m.unit || '').toLowerCase().includes(query)
        );
      });

    if (list.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No materials in saved list. Add a material below or import from Excel / Google Sheet.</div>';
      return;
    }

    wrap.innerHTML = `
      <div class="table-wrap" style="max-height:320px;overflow-y:auto;">
        <table>
          <thead>
            <tr>
              <th style="width:44px;">Tick</th>
              <th>Material Name</th>
              <th>Size / Spec</th>
              <th>Unit</th>
              <th style="width:105px;">Qty</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            ${list
              .map(
                (m) => `
              <tr data-chk-idx="${m.idx}">
                <td><input type="checkbox" class="mat-chk-cb" style="width:18px;height:18px;accent-color:var(--success);cursor:pointer;" /></td>
                <td><strong>${esc(m.name)}</strong></td>
                <td>${esc(m.spec || '—')}</td>
                <td>${esc(m.unit || 'Nos')}</td>
                <td><input type="number" class="mat-chk-qty" min="0" step="0.01" placeholder="Qty" style="width:88px;min-height:32px;padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;" /></td>
                <td><input type="text" class="mat-chk-note" placeholder="Optional note" style="width:100%;min-width:110px;min-height:32px;padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;" /></td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function parseImportMaterialsText(rawText) {
    const lines = String(rawText || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return [];
    const results = [];
    let lastName = '';

    lines.forEach((line, i) => {
      const cols = (line.includes('\t') ? line.split('\t') : line.split(',')).map((c) =>
        c.trim().replace(/^"|"$/g, '')
      );
      if (i === 0) {
        const first = (cols[0] || '').toLowerCase();
        const second = (cols[1] || '').toLowerCase();
        if (first.includes('item') || first.includes('material') || second === 'size') {
          return;
        }
      }
      let name = cols[0] || '';
      const spec = cols[1] || '';
      const qtyRaw = cols[2] || '';
      const qtyMatch = String(qtyRaw).match(/[\d.]+/);
      const qty = qtyMatch ? num(qtyMatch[0]) : 0;
      let unit = cols[3] || '';

      if (!name && spec && lastName) {
        name = lastName;
      }
      if (!name) return;
      lastName = name;

      if (!unit) {
        const lowerQ = String(qtyRaw).toLowerCase();
        if (lowerQ.includes('pack')) unit = 'Packs';
        else if (lowerQ.includes('set')) unit = 'Sets';
        else if (lowerQ.includes('sheet')) unit = 'Sheets';
        else unit = 'Nos';
      }
      results.push({ name, spec, qty, unit });
    });
    return results;
  }

  function renderLiveStock() {
    const wrap = $('matLiveStockWrap');
    if (!wrap) return;
    const inStock = (state.materialRequests || [])
      .filter((m) => m.status === 'Delivered')
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (inStock.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No materials currently in stock. Change any item status to <strong>Delivered / In Stock</strong> to add it here.</div>';
      return;
    }
    wrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Site</th>
              <th>Material &amp; Size</th>
              <th>In Stock Qty</th>
              <th>Delivered Date</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${inStock
              .map((m) => {
                const sName = findSite(m.siteId)?.name || 'Site';
                return `
                <tr>
                  <td><button type="button" class="name-link" data-open-site-materials="${esc(m.siteId)}">${esc(sName)}</button></td>
                  <td><strong>${esc(m.name)}</strong>${m.spec ? ` <small style="color:var(--muted)">(${esc(m.spec)})</small>` : ''}</td>
                  <td><span class="badge badge-p">${num(m.qty)} ${esc(m.unit || 'Nos')}</span></td>
                  <td>${esc(fmtDate(m.date))}</td>
                  <td><button type="button" class="btn btn-secondary btn-sm" data-mark-mat-used="${esc(m.id)}">✓ Mark Used</button></td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderMaterials() {
    seedDefaultMaterials();
    renderSavedMaterialsCatalog();
    renderMaterialChecklist();
    renderMaterialIndent();
    renderLiveStock();
    const sumWrap = $('matSiteSummaryWrap');
    const listWrap = $('materialListWrap');
    const allMats = state.materialRequests || [];

    if (sumWrap) {
      const siteIds = new Set(state.sites.map((s) => s.id));
      allMats.forEach((m) => {
        if (m.siteId) siteIds.add(m.siteId);
      });

      if (siteIds.size === 0 && allMats.length === 0) {
        sumWrap.innerHTML = '<div class="empty-state">No sites added yet. Add a Client / Site in Tab 4 first, then request materials above.</div>';
      } else {
        const rows = [...siteIds].map((id) => {
          const siteObj = findSite(id) || { id, name: 'Unassigned / Deleted Site' };
          const items = allMats.filter((m) => m.siteId === id);
          const itemBreakdown = new Map();
          items.forEach((m) => {
            const key = `${m.name}${m.spec ? ` (${m.spec})` : ''} [${m.unit || 'Nos'}]`;
            itemBreakdown.set(key, (itemBreakdown.get(key) || 0) + num(m.qty));
          });
          const breakdownText = [...itemBreakdown.entries()]
            .map(([k, q]) => `${k}: ${q}`)
            .join(' • ');
          return {
            site: siteObj,
            total: items.length,
            requested: items.filter((m) => m.status === 'Requested').length,
            ordered: items.filter((m) => m.status === 'Ordered').length,
            delivered: items.filter((m) => m.status === 'Delivered').length,
            used: items.filter((m) => m.status === 'Used').length,
            breakdownText
          };
        });
        sumWrap.innerHTML = `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Client / Site</th>
                  <th>Total</th>
                  <th>Requested</th>
                  <th>Ordered</th>
                  <th>Delivered</th>
                  <th>Used</th>
                  <th>Materials &amp; Qty Breakdown</th>
                </tr>
              </thead>
              <tbody>
                ${rows
                  .map(
                    (r) => `
                  <tr>
                    <td><button type="button" class="name-link" data-open-site-materials="${esc(r.site.id)}">${esc(r.site.name)}</button></td>
                    <td><strong>${r.total}</strong></td>
                    <td>${r.requested}</td>
                    <td>${r.ordered}</td>
                    <td class="text-pos">${r.delivered}</td>
                    <td>${r.used}</td>
                    <td><small style="color:#334155;">${esc(r.breakdownText || 'No materials requested yet')}</small></td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`;
      }
    }

    if (!listWrap) return;
    const filtered = getFilteredMaterials();
    if (filtered.length === 0) {
      listWrap.innerHTML = '<div class="empty-state">No material requests match the selected filters.</div>';
      return;
    }

    listWrap.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date / Indent #</th>
              <th>Site</th>
              <th>Material &amp; Spec</th>
              <th>Qty</th>
              <th>Status</th>
              <th>Note</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${filtered
              .map((m) => {
                const sName = findSite(m.siteId)?.name || 'Deleted Site';
                const ind = m.indentNo || getIndentNo(m.date, m.siteId);
                return `
                <tr>
                  <td>
                    <strong>${esc(fmtDate(m.date))}</strong>
                    <br><small style="color:var(--muted)">${esc(ind)}</small>
                  </td>
                  <td><button type="button" class="name-link" data-open-site-materials="${esc(m.siteId)}">${esc(sName)}</button></td>
                  <td>
                    <strong>${esc(m.name)}</strong>
                    ${m.spec ? `<br><small style="color:var(--muted)">${esc(m.spec)}</small>` : ''}
                  </td>
                  <td><strong>${num(m.qty)} ${esc(m.unit || 'Nos')}</strong></td>
                  <td>
                    <select class="mat-row-status" data-mat-id="${esc(m.id)}" style="min-height:32px;padding:3px 6px;border-radius:6px;border:1px solid #cbd5e1;font-size:0.82rem;">
                      <option value="Requested" ${m.status === 'Requested' ? 'selected' : ''}>Requested</option>
                      <option value="Ordered" ${m.status === 'Ordered' ? 'selected' : ''}>Ordered</option>
                      <option value="Delivered" ${m.status === 'Delivered' ? 'selected' : ''}>Delivered / Stock</option>
                      <option value="Used" ${m.status === 'Used' ? 'selected' : ''}>Used</option>
                    </select>
                  </td>
                  <td>${esc(m.note || '—')}</td>
                  <td>
                    <button type="button" class="btn btn-secondary btn-sm" data-edit-mat="${esc(m.id)}">Edit</button>
                    <button type="button" class="btn btn-danger btn-sm" data-del-mat="${esc(m.id)}">Delete</button>
                  </td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  function buildMaterialsSheet(customList, customTitle) {
    const list = customList || getFilteredMaterials();
    const rows = list.map((m) => [
      fmtDate(m.date || ''),
      m.indentNo || getIndentNo(m.date, m.siteId),
      findSite(m.siteId)?.name || 'Unassigned',
      m.name || '',
      m.spec || '',
      num(m.qty),
      m.unit || 'Nos',
      m.status || 'Requested',
      m.note || ''
    ]);
    return {
      name: 'Materials Stock List',
      title: customTitle || 'Site-Wise Material Request & Stock List',
      subtitle: `Generated on ${fmtDate(todayISO())} (${rows.length} entries)`,
      headers: ['Date', 'Indent #', 'Client / Site', 'Material', 'Size / Spec', 'Qty', 'Unit', 'Status', 'Note'],
      colWidths: [90, 110, 150, 165, 115, 65, 70, 100, 155],
      rows
    };
  }

  function buildMaterialSiteSummarySheet() {
    const allMats = state.materialRequests || [];
    const rows = state.sites.map((s) => {
      const items = allMats.filter((m) => m.siteId === s.id);
      return [
        s.name,
        items.length,
        items.filter((m) => m.status === 'Requested').length,
        items.filter((m) => m.status === 'Ordered').length,
        items.filter((m) => m.status === 'Delivered').length,
        items.filter((m) => m.status === 'Used').length
      ];
    });
    return {
      name: 'Material Site Summary',
      title: 'Site-Wise Material Stock Summary',
      subtitle: `Generated on ${fmtDate(todayISO())}`,
      headers: ['Client / Site', 'Total Items', 'Requested', 'Ordered', 'Delivered / Stock', 'Used'],
      colWidths: [180, 90, 90, 90, 120, 90],
      rows
    };
  }

  function buildMaterialPdfBytes(list, siteLabel) {
    const pdfEsc = (s) =>
      String(s ?? '')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');

    const lines = [];
    const textAt = (x, y, size, font, str, rgb = '0.06 0.09 0.16') => {
      lines.push(`BT /${font} ${size} Tf ${rgb} rg 1 0 0 1 ${x} ${y} Tm (${pdfEsc(str)}) Tj ET`);
    };
    const rectFill = (x, y, w, h, rgb) => {
      lines.push(`${rgb} rg ${x} ${y} ${w} ${h} re f`);
    };
    const hLine = (x1, x2, y, rgb = '0.80 0.84 0.89') => {
      lines.push(`${rgb} RG 0.6 w ${x1} ${y} m ${x2} ${y} l S`);
    };

    rectFill(45, 756, 505, 42, '0.12 0.23 0.37');
    textAt(56, 779, 15, 'F2', 'SITE-WISE MATERIAL REQUEST & STOCK LIST', '1 1 1');
    textAt(56, 764, 9, 'F1', `Vinod Monteiro  |  Filter: ${siteLabel}  |  Date: ${fmtDate(todayISO())}`, '0.85 0.90 0.96');

    let y = 732;
    rectFill(45, y - 6, 505, 22, '0.94 0.96 0.98');
    textAt(50, y + 1, 9, 'F2', 'Date', '0.12 0.23 0.37');
    textAt(110, y + 1, 9, 'F2', 'Site', '0.12 0.23 0.37');
    textAt(210, y + 1, 9, 'F2', 'Material & Spec', '0.12 0.23 0.37');
    textAt(395, y + 1, 9, 'F2', 'Qty & Unit', '0.12 0.23 0.37');
    textAt(475, y + 1, 9, 'F2', 'Status', '0.12 0.23 0.37');
    hLine(45, 550, y - 6);
    y -= 22;

    list.slice(0, 32).forEach((m) => {
      const sName = findSite(m.siteId)?.name || 'Unassigned';
      const matLabel = m.spec ? `${m.name} (${m.spec})` : m.name;
      textAt(50, y, 8.5, 'F1', fmtDate(m.date || '').slice(0, 10));
      textAt(110, y, 8.5, 'F1', sName.slice(0, 18));
      textAt(210, y, 8.5, 'F2', matLabel.slice(0, 34));
      textAt(395, y, 8.5, 'F1', `${num(m.qty)} ${m.unit || 'Nos'}`.slice(0, 14));
      textAt(475, y, 8.5, 'F1', String(m.status || 'Requested').slice(0, 14));
      hLine(45, 550, y - 6);
      y -= 20;
    });

    const stream = lines.join('\n');
    const enc = new TextEncoder();
    const hasImg = Boolean(vmLogoPdfInfo.bytes && vmLogoPdfInfo.w > 0 && vmLogoPdfInfo.h > 0);
    const xobjRes = hasImg ? ' /XObject << /Im1 7 0 R >>' : '';
    const textObjs = [
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
      `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >>${xobjRes} >> /Contents 6 0 R >> endobj\n`,
      '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
      '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n',
      `6 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`
    ];

    const parts = [enc.encode('%PDF-1.4\n')];
    let bytePos = parts[0].length;
    const offsets = [0];
    textObjs.forEach((o) => {
      offsets.push(bytePos);
      const b = enc.encode(o);
      parts.push(b);
      bytePos += b.length;
    });
    if (hasImg) {
      offsets.push(bytePos);
      const imgHead = enc.encode(
        `7 0 obj << /Type /XObject /Subtype /Image /Width ${vmLogoPdfInfo.w} /Height ${vmLogoPdfInfo.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${vmLogoPdfInfo.bytes.length} >> stream\n`
      );
      const imgTail = enc.encode('\nendstream endobj\n');
      parts.push(imgHead, vmLogoPdfInfo.bytes, imgTail);
      bytePos += imgHead.length + vmLogoPdfInfo.bytes.length + imgTail.length;
    }
    const objCount = textObjs.length + (hasImg ? 1 : 0);
    const xrefPos = bytePos;
    let xref = `xref\n0 ${objCount + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objCount; i++) {
      xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    }
    xref += `trailer << /Size ${objCount + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
    parts.push(enc.encode(xref));
    return new Blob(parts, { type: 'application/pdf' });
  }

  function openEditPaymentModal(kind, id) {
    const list =
      kind === 'Wage Paid'
        ? state.wagePayments
        : kind === 'Client Advance'
          ? state.clientAdvances
          : state.carpenterAdvances;
    const rec = list.find((x) => x.id === id);
    const modal = $('editPaymentModal');
    if (!rec || !modal) return;
    const personName =
      kind === 'Client Advance'
        ? findSite(rec.siteId)?.name || 'Site'
        : findCarpenter(rec.carpenterId)?.name || 'Carpenter';
    if ($('editPayTitle')) {
      $('editPayTitle').textContent =
        kind === 'Client Advance'
          ? '✏️ Edit Client Payment / Advance Received'
          : kind === 'Carp. Advance'
            ? '✏️ Edit Carpenter Advance Given'
            : '✏️ Edit Wage Payment';
    }
    $('epId').value = rec.id;
    $('epKind').value = kind;
    $('epPersonName').value = `${kind} — ${personName}`;
    if ($('epTypeGroup')) {
      $('epTypeGroup').style.display = kind === 'Client Advance' ? 'flex' : 'none';
    }
    if ($('epPaymentType') && kind === 'Client Advance') {
      $('epPaymentType').value = rec.paymentType || 'Advance Received';
    }
    $('epDate').value = rec.date || todayISO();
    $('epAmount').value = String(num(rec.amount));
    $('epReceivedBy').value = rec.receivedBy || '';
    if ($('epReceivedFrom')) $('epReceivedFrom').value = rec.receivedFrom || '';
    if ($('epCareOf')) $('epCareOf').value = rec.careOf || '';
    $('epNote').value = rec.note || '';
    modal.classList.add('open');
    setTimeout(() => {
      if ($('epAmount')) {
        $('epAmount').focus();
        $('epAmount').select();
      }
    }, 30);
  }

  function openEditMaterialModal(matId) {
    const m = (state.materialRequests || []).find((x) => x.id === matId);
    const modal = $('editMaterialModal');
    if (!m || !modal) return;
    $('emId').value = m.id;
    $('emDate').value = m.date || todayISO();
    $('emSite').innerHTML = state.sites
      .map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`)
      .join('');
    $('emSite').value = m.siteId || '';
    $('emName').value = m.name || '';
    $('emSpec').value = m.spec || '';
    $('emQty').value = String(num(m.qty));
    $('emUnit').value = m.unit || 'Nos';
    $('emStatus').value = m.status || 'Requested';
    $('emNote').value = m.note || '';
    modal.classList.add('open');
  }

  // --- Design Sketches & Plan Files (Site, Client & Work-Wise) ---
  function dataUrlToBlobUrl(dataUrl) {
    try {
      const parts = String(dataUrl || '').split(',');
      const mimeMatch = parts[0].match(/:(.*?);/);
      const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
      const bin = atob(parts[1] || '');
      const len = bin.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    } catch {
      return dataUrl;
    }
  }

  function openSketchInBrowser(sk) {
    const blobUrl = dataUrlToBlobUrl(sk.imageDataUrl);
    const win = window.open(blobUrl, '_blank', 'noopener');
    if (!win) {
      const a = document.createElement('a');
      a.href = blobUrl;
      a.target = '_blank';
      a.rel = 'noopener';
      a.click();
    }
  }

  function readSketchFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Read failed'));
      reader.onload = () => {
        const rawUrl = String(reader.result);
        const isImg = (file.type || '').startsWith('image/');
        const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
        if (!isImg) {
          resolve({
            dataUrl: rawUrl,
            mimeType: file.type || (isPdf ? 'application/pdf' : 'application/octet-stream'),
            fileKind: isPdf ? 'pdf' : 'file'
          });
          return;
        }
        const img = new Image();
        img.onerror = () => resolve({ dataUrl: rawUrl, mimeType: file.type || 'image/jpeg', fileKind: 'image' });
        img.onload = () => {
          const maxDim = 1200;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve({ dataUrl: canvas.toDataURL('image/jpeg', 0.78), mimeType: 'image/jpeg', fileKind: 'image' });
        };
        img.src = rawUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  function renderDesignSketches() {
    const wrap = $('designSketchesWrap');
    if (!wrap) return;
    const all = state.designSketches || [];

    const clientSel = $('skFilterClient');
    if (clientSel) {
      const prevClient = clientSel.value;
      const clients = [...new Set(all.map((s) => (s.clientName || '').trim()).filter(Boolean))].sort();
      clientSel.innerHTML = ['<option value="">All Clients</option>']
        .concat(clients.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`))
        .join('');
      clientSel.value = clients.includes(prevClient) ? prevClient : '';
    }

    const fSite = $('skFilterSite') ? $('skFilterSite').value : '';
    const fClient = $('skFilterClient') ? $('skFilterClient').value : '';
    const fSearch = ($('skFilterSearch')?.value || '').trim().toLowerCase();

    let list = [...all].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (fSite) list = list.filter((s) => s.siteId === fSite);
    if (fClient) list = list.filter((s) => (s.clientName || '').trim() === fClient);
    if (fSearch) {
      list = list.filter((s) => {
        const sName = (findSite(s.siteId)?.name || '').toLowerCase();
        return (
          (s.workName || '').toLowerCase().includes(fSearch) ||
          (s.clientName || '').toLowerCase().includes(fSearch) ||
          (s.fileName || '').toLowerCase().includes(fSearch) ||
          (s.note || '').toLowerCase().includes(fSearch) ||
          sName.includes(fSearch)
        );
      });
    }

    if (list.length === 0) {
      wrap.innerHTML = '<div class="empty-state">No sketches or plan files uploaded yet. Upload any PDF, JPEG, or plan file above.</div>';
      return;
    }

    wrap.innerHTML = `
      <div class="charts-grid">
        ${list
          .map((sk) => {
            const sName = findSite(sk.siteId)?.name || 'General Site';
            const isPdf = sk.fileKind === 'pdf' || (sk.imageDataUrl || '').startsWith('data:application/pdf');
            const isImg = sk.fileKind === 'image' || (sk.imageDataUrl || '').startsWith('data:image/');
            const previewHtml = isImg
              ? `<img src="${sk.imageDataUrl}" alt="${esc(sk.workName)}" data-open-browser-sketch="${esc(sk.id)}" style="width:100%;height:150px;object-fit:cover;border-radius:8px;cursor:pointer;border:1px solid #e2e8f0;margin-bottom:8px;" />`
              : `<div data-open-browser-sketch="${esc(sk.id)}" style="width:100%;height:150px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#eff6ff;border:1px dashed #93c5fd;border-radius:8px;cursor:pointer;margin-bottom:8px;padding:10px;text-align:center;">
                   <span style="font-size:2rem;">${isPdf ? '📄' : '📁'}</span>
                   <strong style="font-size:0.85rem;color:#1e3a8a;margin-top:4px;">${isPdf ? 'PDF Plan' : 'Plan File'}</strong>
                   <small style="color:#475569;word-break:break-all;">${esc(sk.fileName || sk.workName)}</small>
                 </div>`;
            return `
          <div class="chart-card" style="padding:12px;">
            ${previewHtml}
            <div style="font-size:0.92rem;font-weight:700;color:#0f172a;">${esc(sk.workName)}</div>
            <div style="font-size:0.82rem;color:#475569;margin:3px 0 8px;">
              🏠 ${esc(sName)} • 👤 ${esc(sk.clientName)} • 📅 ${esc(fmtDate(sk.date))}
              ${sk.note ? `<br>📝 ${esc(sk.note)}` : ''}
            </div>
            <div class="btn-row">
              <button type="button" class="btn btn-primary btn-sm" data-open-browser-sketch="${esc(sk.id)}">🌐 Open in Browser</button>
              <button type="button" class="btn btn-secondary btn-sm" data-view-sketch="${esc(sk.id)}">🔍 Preview</button>
              <button type="button" class="btn btn-danger btn-sm" data-del-sketch="${esc(sk.id)}">Delete</button>
            </div>
          </div>`;
          })
          .join('')}
      </div>`;
  }

  // --- WhatsApp Direct Share Helpers ---
  function normalizeWaPhone(rawPhone) {
    const digits = String(rawPhone || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.length === 10) return '91' + digits;
    if (digits.startsWith('0') && digits.length === 11) return '91' + digits.slice(1);
    return digits;
  }

  function buildAttendanceReportWhatsAppText(dateIso) {
    const saved = state.attendance.filter((a) => a.date === dateIso);
    const lines = [
      `*DAILY ATTENDANCE REPORT (${dayLabel(dateIso)})*`,
      `Vinod Monteiro • 8123612333`,
      ''
    ];
    let total = 0;
    if (saved.length > 0) {
      saved.forEach((a, i) => {
        const cName = findCarpenter(a.carpenterId)?.name || 'Carpenter';
        const sName = findSite(a.siteId)?.name || 'No Site';
        const st = a.status === 'P' ? 'Present' : a.status === 'H' ? 'Half Day' : 'Absent';
        total += num(a.earned);
        lines.push(`${i + 1}. *${cName}* — ${st} (${sName}) | *${money(a.earned)}*`);
      });
    } else {
      state.carpenters.forEach((c, i) => {
        const d = attDraft[c.id] || { status: 'P', splitMode: false, siteId: '', siteId2: '', otMode: 'none', extraAmount: 0 };
        const otAmt = computeOtAmount(c.dailyRate, d.status, d.otMode);
        const half2 = d.splitMode && d.status !== 'A' ? num(c.dailyRate) * 0.5 : 0;
        const earned = computeEarned(c.dailyRate, d.status, otAmt, d.extraAmount) + half2;
        total += earned;
        const s1 = findSite(d.siteId)?.name || 'No Site';
        const stLabel = d.splitMode && d.status !== 'A'
          ? `Split (${s1} + ${findSite(d.siteId2)?.name || 'No Site'})`
          : d.status === 'P' ? `Present (${s1})` : d.status === 'H' ? `Half Day (${s1})` : 'Absent';
        lines.push(`${i + 1}. *${c.name}* — ${stLabel} | *${money(earned)}*`);
      });
    }
    lines.push('', `*Day Total Wages: ${money(total)}*`);
    return lines.join('\n');
  }

  function buildWeeklySummaryWhatsAppText() {
    const start = $('weekStart')?.value || currentWeekMondayISO();
    const end = $('weekEnd')?.value || currentWeekSundayISO();
    const rows = state.carpenters.map((c) => {
      const entries = state.attendance.filter((a) => a.carpenterId === c.id && (!start || a.date >= start) && (!end || a.date <= end));
      const days = entries.reduce((s, a) => s + (a.status === 'P' ? 1 : a.status === 'H' ? 0.5 : 0), 0);
      const earned = entries.reduce((s, a) => s + num(a.earned), 0);
      return { name: c.name, days, earned };
    });
    const grand = rows.reduce((s, r) => s + r.earned, 0);
    return [
      `*WEEKLY ATTENDANCE & WAGE SUMMARY*`,
      `Period: ${fmtDate(start)} to ${fmtDate(end)}`,
      `Vinod Monteiro • 8123612333`,
      '',
      ...rows.map((r, i) => `${i + 1}. *${r.name}*: ${r.days} days | *${money(r.earned)}*`),
      '',
      `*Total Weekly Earnings: ${money(grand)}*`
    ].join('\n');
  }

  function buildCarpenterStatusWhatsAppText(carpId) {
    const c = findCarpenter(carpId);
    const sum = getCarpenterSummaries().find((s) => s.carpenter.id === carpId);
    if (!c || !sum) return '';
    const recent = state.attendance
      .filter((a) => a.carpenterId === carpId)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .slice(0, 5);
    const lines = [
      `*CARPENTER STATUS & WAGE STATEMENT*`,
      `Worker: *${c.name}* (Rate: ${money(c.dailyRate)}/day)`,
      `Date: ${fmtDate(todayISO())}`,
      '',
      `Work Days: ${sum.workDays}`,
      `Total Earned: ${money(sum.totalEarned)}`,
      `Wages Paid: ${money(sum.totalPaid)}`,
      `Advances Taken: ${money(sum.totalAdvance)}`,
      `*Net Balance Due: ${money(sum.netBalance)}*`
    ];
    if (recent.length > 0) {
      lines.push('', '*Recent Attendance:*');
      recent.forEach((a) => {
        const st = a.status === 'P' ? 'Present' : a.status === 'H' ? 'Half' : 'Absent';
        lines.push(`• ${fmtDate(a.date)}: ${st} (${findSite(a.siteId)?.name || 'Site'}) = ${money(a.earned)}`);
      });
    }
    return lines.join('\n');
  }

  function buildPaymentReceiptWhatsAppText(kind, id) {
    const list =
      kind === 'Wage Paid'
        ? state.wagePayments
        : kind === 'Client Advance'
          ? state.clientAdvances
          : state.carpenterAdvances;
    const rec = list.find((x) => x.id === id);
    if (!rec) return null;
    if (kind === 'Client Advance') {
      const site = findSite(rec.siteId);
      const label = rec.paymentType || 'Advance Received';
      const lines = [
        `*${label.toUpperCase()} RECEIPT*`,
        `From: Vinod Monteiro (8123612333)`,
        `Date: ${fmtDate(rec.date)}`,
        `Client / Site: *${site?.name || 'Site'}*`,
        `Amount Received: *${money(rec.amount)}*`
      ];
      if (rec.receivedBy) lines.push(`Received By: ${rec.receivedBy}`);
      if (rec.receivedFrom) lines.push(`Received From: ${rec.receivedFrom}`);
      if (rec.careOf) lines.push(`C/o: ${rec.careOf}`);
      if (rec.note) lines.push(`Note: ${rec.note}`);
      return { text: lines.join('\n'), phone: site?.phone || '' };
    }
    const c = findCarpenter(rec.carpenterId);
    const sum = getCarpenterSummaries().find((s) => s.carpenter.id === rec.carpenterId);
    const title = kind === 'Wage Paid' ? 'WAGE PAYMENT RECEIPT' : 'ADVANCE GIVEN RECEIPT';
    const lines = [
      `*${title}*`,
      `From: Vinod Monteiro (8123612333)`,
      `Date: ${fmtDate(rec.date)}`,
      `Carpenter: *${c?.name || 'Carpenter'}*`,
      `Amount Paid: *${money(rec.amount)}*`
    ];
    if (rec.receivedBy) lines.push(`Paid By: ${rec.receivedBy}`);
    if (rec.note) lines.push(`Note: ${rec.note}`);
    if (sum) lines.push(`*Current Net Balance: ${money(sum.netBalance)}*`);
    return { text: lines.join('\n'), phone: c?.phone || '' };
  }

  function openWhatsApp(text, phone) {
    const p = normalizeWaPhone(phone);
    const base = p ? `https://wa.me/${p}` : 'https://wa.me/';
    const url = `${base}?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener');
    showToast('Opening WhatsApp...');
  }

  function buildInvoiceWhatsAppText(inv) {
    const lines = [
      `*${inv.docType || 'INVOICE'}: ${inv.invNumber || 'INV'}*`,
      `From: ${inv.bizName} (${inv.bizPhone})`,
      `Date: ${fmtDate(inv.invDate)}`,
      `Bill To: ${inv.clientName || 'Customer'}`,
      '',
      '*Work / Items:*',
      ...inv.items.map(
        (it, i) => `${i + 1}. ${it.description} (${it.qtyLabel || it.qty} @ ${money(it.rate)}) = *${money(it.amount)}*`
      ),
      '',
      `Total Bill: *${money(inv.subtotal)}*`,
      `Less Advance: ${money(inv.advancePaid)}${inv.advanceDate || inv.advanceFrom ? ` (${[inv.advanceDate ? fmtDate(inv.advanceDate) : '', inv.advanceFrom ? `From: ${inv.advanceFrom}` : ''].filter(Boolean).join(', ')})` : ''}`,
      `*Balance Due: ${money(inv.balanceDue)}*`
    ];
    if (inv.notes) lines.push('', `Note: ${inv.notes}`);
    return lines.join('\n');
  }

  function buildReportWhatsAppText(reportKey) {
    const dateStr = fmtDate(todayISO());
    if (reportKey === 'site_summary') {
      const sites = getSiteSummaries();
      return [
        `*SITE-WISE ACCOUNT SUMMARY (${dateStr})*`,
        `From: Vinod Monteiro`,
        '',
        ...sites.map(
          (s, i) =>
            `${i + 1}. *${s.site.name}*\n   Labor: ${money(s.laborCost)} | Adv: ${money(s.advancesReceived)} | Bal: ${money(s.balance)}`
        )
      ].join('\n');
    }
    if (reportKey === 'carpenter_summary') {
      const carps = getCarpenterSummaries();
      return [
        `*CARPENTER WAGES SUMMARY (${dateStr})*`,
        '',
        ...carps.map(
          (c, i) =>
            `${i + 1}. *${c.carpenter.name}*: ${c.workDays}d | Earned ${money(c.totalEarned)} | Paid ${money(c.totalPaid + c.totalAdvance)} | Bal *${money(c.netBalance)}*`
        )
      ].join('\n');
    }
    if (reportKey === 'materials') {
      const list = getFilteredMaterials().slice(0, 25);
      return [
        `*MATERIAL STOCK & REQUESTS (${dateStr})*`,
        '',
        ...list.map(
          (m, i) =>
            `${i + 1}. ${m.name}${m.spec ? ` (${m.spec})` : ''} - ${num(m.qty)} ${m.unit || 'Nos'} [${m.status}] (${findSite(m.siteId)?.name || 'Site'})`
        )
      ].join('\n');
    }
    const carps = getCarpenterSummaries();
    const sites = getSiteSummaries();
    const totEarned = carps.reduce((s, r) => s + r.totalEarned, 0);
    const totPaid = carps.reduce((s, r) => s + r.totalPaid + r.totalAdvance, 0);
    const totBal = carps.reduce((s, r) => s + r.netBalance, 0);
    const totAdv = sites.reduce((s, r) => s + r.advancesReceived, 0);
    return [
      `*CARPENTER LEDGER REPORT (${dateStr})*`,
      `Vinod Monteiro • 8123612333`,
      '',
      `Workers: ${carps.length} | Sites: ${sites.length}`,
      `Total Wages Earned: ${money(totEarned)}`,
      `Total Paid + Adv: ${money(totPaid)}`,
      `Net Balance Due: *${money(totBal)}*`,
      `Client Advances Recd: ${money(totAdv)}`
    ].join('\n');
  }

  function buildReportPdfBytes(reportKey) {
    const pdfEsc = (s) =>
      String(s ?? '')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/\\/g, '\\\\')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)');
    const rs = (v) =>
      'Rs. ' + num(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const lines = [];
    const textAt = (x, y, size, font, str, rgb = '0.06 0.09 0.16') => {
      lines.push(`BT /${font} ${size} Tf ${rgb} rg 1 0 0 1 ${x} ${y} Tm (${pdfEsc(str)}) Tj ET`);
    };
    const rectFill = (x, y, w, h, rgb) => {
      lines.push(`${rgb} rg ${x} ${y} ${w} ${h} re f`);
    };
    const hLine = (x1, x2, y, rgb = '0.80 0.84 0.89') => {
      lines.push(`${rgb} RG 0.6 w ${x1} ${y} m ${x2} ${y} l S`);
    };

    const titles = {
      site_summary: 'SITE-WISE ACCOUNT SUMMARY',
      carpenter_summary: 'CARPENTER FINANCIAL SUMMARY',
      weekly_summary: 'WEEKLY WAGE SUMMARY',
      attendance_history: 'SAVED ATTENDANCE HISTORY',
      payment_history: 'PAYMENT & ADVANCE HISTORY',
      invoices: 'SAVED INVOICES SUMMARY',
      materials: 'MATERIAL STOCK & REQUESTS',
      complete: 'COMPLETE CARPENTER LEDGER REPORT'
    };
    rectFill(45, 756, 505, 42, '0.12 0.23 0.37');
    textAt(56, 779, 14, 'F2', titles[reportKey] || titles.complete, '1 1 1');
    textAt(56, 764, 9, 'F1', `Vinod Monteiro (8123612333)  |  Date: ${fmtDate(todayISO())}`, '0.85 0.90 0.96');

    let y = 732;
    const addRow = (c1, c2, c3, c4) => {
      if (y < 60) return;
      textAt(50, y, 9, 'F1', String(c1 || '').slice(0, 28));
      textAt(230, y, 9, 'F1', String(c2 || '').slice(0, 18));
      textAt(355, y, 9, 'F1', String(c3 || '').slice(0, 16));
      textAt(465, y, 9, 'F2', String(c4 || '').slice(0, 16));
      hLine(45, 550, y - 6);
      y -= 20;
    };

    if (reportKey === 'site_summary') {
      addRow('Client / Site', 'Labor Cost', 'Advances', 'Balance');
      getSiteSummaries().forEach((s) => addRow(s.site.name, rs(s.laborCost), rs(s.advancesReceived), rs(s.balance)));
    } else if (reportKey === 'carpenter_summary') {
      addRow('Carpenter', 'Days', 'Earned', 'Net Balance');
      getCarpenterSummaries().forEach((c) => addRow(c.carpenter.name, c.workDays, rs(c.totalEarned), rs(c.netBalance)));
    } else if (reportKey === 'materials') {
      addRow('Material & Spec', 'Site', 'Qty', 'Status');
      getFilteredMaterials().slice(0, 30).forEach((m) =>
        addRow(`${m.name}${m.spec ? ` (${m.spec})` : ''}`, findSite(m.siteId)?.name || 'Site', `${num(m.qty)} ${m.unit}`, m.status)
      );
    } else {
      const carps = getCarpenterSummaries();
      const sites = getSiteSummaries();
      addRow('Carpenter', 'Days', 'Earned', 'Balance');
      carps.slice(0, 16).forEach((c) => addRow(c.carpenter.name, c.workDays, rs(c.totalEarned), rs(c.netBalance)));
      y -= 10;
      if (y > 100) {
        addRow('Client / Site', 'Labor Cost', 'Advances', 'Balance');
        sites.slice(0, 12).forEach((s) => addRow(s.site.name, rs(s.laborCost), rs(s.advancesReceived), rs(s.balance)));
      }
    }

    const stream = lines.join('\n');
    const objs = [
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >> endobj',
      '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
      '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj',
      `6 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (const o of objs) {
      offsets.push(pdf.length);
      pdf += o + '\n';
    }
    const xrefPos = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objs.length; i++) {
      pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    }
    pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
    return new Blob([pdf], { type: 'application/pdf' });
  }

  async function sharePdfToWhatsAppOrDownload(blob, filename) {
    try {
      const file = new File([blob], filename, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: filename
        });
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('PDF downloaded! Attach it directly in WhatsApp.');
  }

  // --- Full Details & Edit Modals ---
  function openDateDetailsModal(date) {
    const modal = $('dateDetailsModal');
    const title = $('dateDetailsTitle');
    const body = $('dateDetailsBody');
    if (!modal || !body) return;
    const locked = isDateLocked(date);
    title.textContent = `📅 ${dayLabel(date)} — Full Attendance Details`;

    const entries = state.attendance.filter((a) => a.date === date);
    const totalEarned = entries.reduce((s, a) => s + num(a.earned), 0);

    const rowsHtml = entries.length
      ? entries
          .map((a) => {
            const cName = findCarpenter(a.carpenterId)?.name || 'Deleted Carpenter';
            const sName = findSite(a.siteId)?.name || '—';
            const badgeCls = a.status === 'P' ? 'badge-p' : a.status === 'H' ? 'badge-h' : 'badge-a';
            const statusLbl = a.status === 'P' ? 'Present' : a.status === 'H' ? 'Half Day' : 'Absent';
            const otTxt =
              a.otMode === 'full' ? `Full OT (${money(a.overtime)})` : a.otMode === 'half' ? `Half OT (${money(a.overtime)})` : 'No OT';
            return `
              <tr>
                <td><button type="button" class="name-link" data-open-carp="${esc(a.carpenterId)}">${esc(cName)}</button></td>
                <td>${a.siteId ? `<button type="button" class="name-link" data-open-site="${esc(a.siteId)}">${esc(sName)}</button>` : '—'}</td>
                <td><span class="badge ${badgeCls}">${statusLbl}</span></td>
                <td>${esc(otTxt)}</td>
                <td>${money(a.extraAmount || 0)}</td>
                <td><strong>${money(a.earned)}</strong></td>
                <td>
                  <button class="btn btn-secondary btn-sm" data-edit-att="${esc(a.id)}" type="button">Edit</button>
                  <button class="btn btn-danger btn-sm" data-del-att="${esc(a.id)}" type="button">Del</button>
                </td>
              </tr>`;
          })
          .join('')
      : '<tr><td colspan="7" style="text-align:center;color:var(--muted);">No entries for this date.</td></tr>';

    body.innerHTML = `
      <div class="btn-row" style="justify-content:space-between;align-items:center;margin-bottom:12px;">
        <div>
          <span class="badge ${locked ? 'badge-h' : 'badge-p'}">${locked ? '🔒 Date Locked' : '🔓 Date Open'}</span>
          <strong style="margin-left:8px;">Day Total: ${money(totalEarned)}</strong>
        </div>
        <button class="btn btn-secondary btn-sm" data-toggle-lock-date="${esc(date)}" type="button">
          ${locked ? '🔓 Unlock Date' : '🔒 Lock Date'}
        </button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Carpenter</th>
              <th>Site</th>
              <th>Status</th>
              <th>OT</th>
              <th>Additional ₹</th>
              <th>Earned</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
    modal.classList.add('open');
  }

  function openCarpenterDetailsModal(carpId) {
    const c = findCarpenter(carpId);
    const modal = $('personDetailsModal');
    const title = $('personDetailsTitle');
    const body = $('personDetailsBody');
    if (!c || !modal || !body) return;
    modal.dataset.viewType = 'carp';
    modal.dataset.viewId = carpId;

    const sum = getCarpenterSummaries().find((s) => s.carpenter.id === carpId);
    const att = state.attendance.filter((a) => a.carpenterId === carpId).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const txs = [
      ...state.wagePayments.filter((p) => p.carpenterId === carpId).map((p) => ({ ...p, kind: 'Wage Paid' })),
      ...state.carpenterAdvances.filter((a) => a.carpenterId === carpId).map((a) => ({ ...a, kind: 'Advance' }))
    ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    title.textContent = `👷 ${c.name} — Full Details`;
    body.innerHTML = `
      <div class="kpi-grid" style="margin-bottom:14px;">
        <div class="kpi-card kpi-blue"><div class="kpi-label">Daily Rate</div><div class="kpi-value">${money(c.dailyRate)}</div></div>
        <div class="kpi-card kpi-teal"><div class="kpi-label">Work Days</div><div class="kpi-value">${sum ? sum.workDays : 0}</div></div>
        <div class="kpi-card kpi-green"><div class="kpi-label">Total Earned</div><div class="kpi-value">${money(sum ? sum.totalEarned : 0)}</div></div>
        <div class="kpi-card kpi-amber"><div class="kpi-label">Net Balance</div><div class="kpi-value">${money(sum ? sum.netBalance : 0)}</div></div>
      </div>
      <p class="helper-text" style="margin-bottom:10px;">Phone: <strong>${esc(c.phone || '—')}</strong> • Starting Advance: <strong>${money(c.startingAdvance)}</strong> • Paid: <strong>${money(sum ? sum.totalPaid : 0)}</strong> • Advances: <strong>${money(sum ? sum.totalAdvance : 0)}</strong></p>
      <div class="btn-row" style="margin-bottom:12px;">
        <button type="button" class="btn btn-success btn-sm" data-wa-carp="${esc(carpId)}">💬 Send Status on WhatsApp</button>
      </div>

      <h4 style="margin:10px 0 6px;">Attendance Logs (${att.length})</h4>
      <div class="table-wrap" style="margin-bottom:14px;">
        <table>
          <thead><tr><th>Date</th><th>Site</th><th>Status</th><th>OT</th><th>Addl ₹</th><th>Earned</th><th>Edit</th></tr></thead>
          <tbody>
            ${
              att.length
                ? att
                    .map((a) => {
                      const sName = findSite(a.siteId)?.name || '—';
                      return `<tr>
                        <td><button type="button" class="date-link" data-open-date="${esc(a.date)}">${esc(dayLabel(a.date))}</button></td>
                        <td>${esc(sName)}</td>
                        <td>${a.status === 'P' ? 'Present' : a.status === 'H' ? 'Half' : 'Absent'}</td>
                        <td>${money(a.overtime)}</td>
                        <td>${money(a.extraAmount || 0)}</td>
                        <td><strong>${money(a.earned)}</strong></td>
                        <td><button class="btn btn-secondary btn-sm" data-edit-att="${esc(a.id)}" type="button">Edit</button></td>
                      </tr>`;
                    })
                    .join('')
                : '<tr><td colspan="7" style="text-align:center;color:var(--muted);">No attendance yet.</td></tr>'
            }
          </tbody>
        </table>
      </div>

      <h4 style="margin:10px 0 6px;">Payments &amp; Advances (${txs.length})</h4>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Type</th><th>Amount</th><th>Received / Paid By</th><th>Note</th><th>Action</th></tr></thead>
          <tbody>
            ${
              txs.length
                ? txs
                    .map(
                      (t) => `<tr>
                        <td>${esc(fmtDate(t.date))}</td>
                        <td>${esc(t.kind)}</td>
                        <td><strong>${money(t.amount)}</strong></td>
                        <td>${esc(t.receivedBy || '—')}</td>
                        <td>${esc(t.note || '—')}</td>
                        <td><button class="btn btn-secondary btn-sm" data-edit-tx="${esc(t.kind === 'Wage Paid' ? 'Wage Paid' : 'Carp. Advance')}|${esc(t.id)}" type="button">✏️ Edit</button></td>
                      </tr>`
                    )
                    .join('')
                : '<tr><td colspan="6" style="text-align:center;color:var(--muted);">No payments or advances yet.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;
    modal.classList.add('open');
  }

  function openSiteMaterialsModal(siteId) {
    const s = findSite(siteId) || { id: siteId, name: 'Unassigned / Deleted Site' };
    const modal = $('personDetailsModal');
    const title = $('personDetailsTitle');
    const body = $('personDetailsBody');
    if (!modal || !body) return;

    const mats = (state.materialRequests || [])
      .filter((m) => m.siteId === siteId)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    const grouped = new Map();
    mats.forEach((m) => {
      const key = `${m.name}||${m.spec || ''}||${m.unit || 'Nos'}`;
      if (!grouped.has(key)) {
        grouped.set(key, { name: m.name, spec: m.spec || '', unit: m.unit || 'Nos', qty: 0 });
      }
      grouped.get(key).qty += num(m.qty);
    });

    title.textContent = `🧱 ${s.name} — Site Materials & Stock`;
    body.innerHTML = `
      <div class="kpi-grid" style="margin-bottom:14px;">
        <div class="kpi-card kpi-blue"><div class="kpi-label">Total Requests</div><div class="kpi-value">${mats.length}</div></div>
        <div class="kpi-card kpi-amber"><div class="kpi-label">Requested</div><div class="kpi-value">${mats.filter((m) => m.status === 'Requested').length}</div></div>
        <div class="kpi-card kpi-teal"><div class="kpi-label">Ordered</div><div class="kpi-value">${mats.filter((m) => m.status === 'Ordered').length}</div></div>
        <div class="kpi-card kpi-green"><div class="kpi-label">Delivered / Stock</div><div class="kpi-value">${mats.filter((m) => m.status === 'Delivered').length}</div></div>
      </div>

      <div class="btn-row" style="margin-bottom:12px;">
        <button type="button" class="btn btn-success btn-sm" data-site-mat-excel="${esc(siteId)}">📊 Download Site Excel</button>
        <button type="button" class="btn btn-primary btn-sm" data-site-mat-pdf="${esc(siteId)}">📥 Download Site PDF</button>
      </div>

      <h4 style="margin:10px 0 6px;">Grouped Material Totals (${grouped.size} items)</h4>
      <div class="table-wrap" style="margin-bottom:14px;">
        <table>
          <thead><tr><th>Material</th><th>Size / Spec</th><th>Total Qty</th></tr></thead>
          <tbody>
            ${
              grouped.size
                ? [...grouped.values()]
                    .map(
                      (g) => `<tr>
                        <td><strong>${esc(g.name)}</strong></td>
                        <td>${esc(g.spec || '—')}</td>
                        <td><strong>${g.qty} ${esc(g.unit)}</strong></td>
                      </tr>`
                    )
                    .join('')
                : '<tr><td colspan="3" style="text-align:center;color:var(--muted);">No materials requested for this site yet.</td></tr>'
            }
          </tbody>
        </table>
      </div>

      <h4 style="margin:10px 0 6px;">All Material Requests (${mats.length})</h4>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Material &amp; Spec</th><th>Qty</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>
            ${
              mats.length
                ? mats
                    .map(
                      (m) => `<tr>
                        <td>${esc(fmtDate(m.date))}</td>
                        <td><strong>${esc(m.name)}</strong>${m.spec ? ` <small style="color:var(--muted)">(${esc(m.spec)})</small>` : ''}</td>
                        <td><strong>${num(m.qty)} ${esc(m.unit || 'Nos')}</strong></td>
                        <td>${esc(m.status || 'Requested')}</td>
                        <td>${esc(m.note || '—')}</td>
                      </tr>`
                    )
                    .join('')
                : '<tr><td colspan="5" style="text-align:center;color:var(--muted);">No material requests yet.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;
    modal.classList.add('open');
  }

  function openSiteDetailsModal(siteId) {
    const s = findSite(siteId);
    const modal = $('personDetailsModal');
    const title = $('personDetailsTitle');
    const body = $('personDetailsBody');
    if (!s || !modal || !body) return;
    modal.dataset.viewType = 'site';
    modal.dataset.viewId = siteId;

    const sum = getSiteSummaries().find((x) => x.site.id === siteId);
    const invStats = getSiteInvoiceStats(s);
    const att = state.attendance.filter((a) => a.siteId === siteId).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const advs = state.clientAdvances.filter((ca) => ca.siteId === siteId).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const mats = (state.materialRequests || []).filter((m) => m.siteId === siteId).sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    title.textContent = `🏠 ${s.name} — Full Site Details`;
    body.innerHTML = `
      <div class="kpi-grid" style="margin-bottom:14px;">
        <div class="kpi-card kpi-blue"><div class="kpi-label">Labor Cost</div><div class="kpi-value">${money(sum ? sum.laborCost : 0)}</div></div>
        <div class="kpi-card kpi-green"><div class="kpi-label">Client Advances</div><div class="kpi-value">${money(invStats.advanceReceived)}</div></div>
        <div class="kpi-card kpi-amber"><div class="kpi-label">Total Billed</div><div class="kpi-value">${money(invStats.totalBill)}</div></div>
        <div class="kpi-card kpi-teal"><div class="kpi-label">Bill Balance</div><div class="kpi-value">${money(invStats.balance)}</div></div>
      </div>
      <p class="helper-text" style="margin-bottom:12px;">Contact: <strong>${esc(s.contactPerson || '—')}</strong> • Phone: <strong>${esc(s.phone || '—')}</strong> • Address: <strong>${esc(s.address || '—')}</strong></p>

      <h4 style="margin:10px 0 6px;">Client Advances &amp; Payments Received (${advs.length})</h4>
      <div class="table-wrap" style="margin-bottom:14px;">
        <table>
          <thead><tr><th>Date</th><th>Type</th><th>Amount</th><th>Received By</th><th>Received From</th><th>Note</th><th>Action</th></tr></thead>
          <tbody>
            ${
              advs.length
                ? advs
                    .map(
                      (ca) => `<tr>
                        <td>${esc(fmtDate(ca.date))}</td>
                        <td>${esc(ca.paymentType || 'Advance Received')}</td>
                        <td><strong>${money(ca.amount)}</strong></td>
                        <td>${esc(ca.receivedBy || '—')}</td>
                        <td>${esc(ca.receivedFrom || '—')}</td>
                        <td>${esc(ca.note || '—')}</td>
                        <td><button class="btn btn-secondary btn-sm" data-edit-tx="Client Advance|${esc(ca.id)}" type="button">✏️ Edit</button></td>
                      </tr>`
                    )
                    .join('')
                : '<tr><td colspan="7" style="text-align:center;color:var(--muted);">No client advances recorded.</td></tr>'
            }
          </tbody>
        </table>
      </div>

      <h4 style="margin:10px 0 6px;">Site Attendance Logs (${att.length})</h4>
      <div class="table-wrap" style="margin-bottom:14px;">
        <table>
          <thead><tr><th>Date</th><th>Carpenter</th><th>Status</th><th>OT</th><th>Addl ₹</th><th>Earned</th></tr></thead>
          <tbody>
            ${
              att.length
                ? att
                    .map((a) => {
                      const cName = findCarpenter(a.carpenterId)?.name || 'Deleted';
                      return `<tr>
                        <td><button type="button" class="date-link" data-open-date="${esc(a.date)}">${esc(dayLabel(a.date))}</button></td>
                        <td><button type="button" class="name-link" data-open-carp="${esc(a.carpenterId)}">${esc(cName)}</button></td>
                        <td>${a.status === 'P' ? 'Present' : a.status === 'H' ? 'Half' : 'Absent'}</td>
                        <td>${money(a.overtime)}</td>
                        <td>${money(a.extraAmount || 0)}</td>
                        <td><strong>${money(a.earned)}</strong></td>
                      </tr>`;
                    })
                    .join('')
                : '<tr><td colspan="6" style="text-align:center;color:var(--muted);">No attendance logged for this site.</td></tr>'
            }
          </tbody>
        </table>
      </div>

      <h4 style="margin:10px 0 6px;">Site Materials Requested &amp; Stock (${mats.length})</h4>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Material &amp; Spec</th><th>Qty</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>
            ${
              mats.length
                ? mats
                    .map(
                      (m) => `<tr>
                        <td>${esc(fmtDate(m.date))}</td>
                        <td><strong>${esc(m.name)}</strong>${m.spec ? ` <small style="color:var(--muted)">(${esc(m.spec)})</small>` : ''}</td>
                        <td><strong>${num(m.qty)} ${esc(m.unit || 'Nos')}</strong></td>
                        <td>${esc(m.status || 'Requested')}</td>
                        <td>${esc(m.note || '—')}</td>
                      </tr>`
                    )
                    .join('')
                : '<tr><td colspan="5" style="text-align:center;color:var(--muted);">No materials requested for this site.</td></tr>'
            }
          </tbody>
        </table>
      </div>`;
    modal.classList.add('open');
  }

  function openEditAttendanceModal(attId) {
    const rec = state.attendance.find((a) => a.id === attId);
    const modal = $('editAttendanceModal');
    if (!rec || !modal) return;
    const carp = findCarpenter(rec.carpenterId);
    $('eaId').value = rec.id;
    $('eaCarpName').value = carp ? carp.name : 'Deleted Carpenter';
    $('eaDate').value = rec.date || todayISO();
    $('eaSite').innerHTML = ['<option value="">-- No Site --</option>']
      .concat(state.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`))
      .join('');
    $('eaSite').value = rec.siteId || '';
    $('eaStatus').value = rec.status || 'P';
    $('eaOtMode').value = rec.otMode || 'none';
    $('eaExtra').value = String(num(rec.extraAmount));
    modal.classList.add('open');
  }

  // --- Init ---
  function smartCapitalizeText(val, { mode = 'words' } = {}) {
    const str = String(val ?? '');
    if (!str.trim()) return str;
    if (mode === 'sentence') {
      return str.replace(/^\s*([a-z])/, (_, ch) => ch.toUpperCase());
    }
    return str.replace(/\b([a-z])([a-z0-9']*)/g, (full, first, rest) => {
      if (full.length > 1 && full === full.toUpperCase()) return full;
      return first.toUpperCase() + rest;
    });
  }

  function enableSpellcheckAndCapitalization() {
    const skipIds = new Set(['invNumber', 'cloudDbUrlInput', 'roomPinInput']);
    const applyAttrs = (el) => {
      if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
      if (el.tagName === 'INPUT' && el.type && !['text', 'search'].includes(el.type)) return;
      if (skipIds.has(el.id)) return;
      el.setAttribute('spellcheck', 'true');
      el.setAttribute('autocapitalize', el.id === 'invNotes' ? 'sentences' : 'words');
    };
    document.addEventListener('click', (e) => {
      const animBtn = e.target.closest('.btn');
      if (animBtn) {
        animBtn.classList.remove('btn-pop');
        void animBtn.offsetWidth;
        animBtn.classList.add('btn-pop');
        setTimeout(() => animBtn.classList.remove('btn-pop'), 360);
      }
    });
    document.querySelectorAll('input, textarea').forEach(applyAttrs);
    document.addEventListener('focusin', (e) => applyAttrs(e.target));
    document.addEventListener('change', (e) => {
      const el = e.target;
      if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
      if (el.tagName === 'INPUT' && el.type && !['text', 'search'].includes(el.type)) return;
      if (skipIds.has(el.id)) return;
      const mode = el.tagName === 'TEXTAREA' || el.id === 'invNotes' || el.id.toLowerCase().includes('note') ? 'sentence' : 'words';
      const formatted = smartCapitalizeText(el.value, { mode });
      if (formatted !== el.value) {
        el.value = formatted;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  }

  // --- Multilingual Data Agent (Keyboard + Voice) ---
  function parseAgentDateFromQuery(q) {
    const lower = q.toLowerCase();
    if (/(today|aaj|आज|ivattu|ಇವತ್ತು|inniku|இன்று|ee\s*roju|ఈరోజు)/i.test(lower)) {
      return todayISO();
    }
    if (/(yesterday|kal|कल|ninne|ನಿన్నೆ|ninnu|నిన్న)/i.test(lower)) {
      return shiftDaysISO(-1);
    }
    const dmy = q.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
    if (dmy) {
      const dd = dmy[1].padStart(2, '0');
      const mm = dmy[2].padStart(2, '0');
      const yyyy = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
      return `${yyyy}-${mm}-${dd}`;
    }
    const iso = q.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (iso) return iso[0];
    return '';
  }

  function runAppDataAgent(rawQuery) {
    const query = String(rawQuery || '').trim();
    const lower = query.toLowerCase();
    const dateIso = parseAgentDateFromQuery(query);

    const carpSums = getCarpenterSummaries();
    const siteSums = getSiteSummaries();

    // Direct entity matches
    const matchedCarps = carpSums.filter((s) => {
      const name = (s.carpenter.name || '').toLowerCase();
      return name && (lower.includes(name) || name.split(/\s+/).some((w) => w.length >= 3 && lower.includes(w)));
    });
    const matchedSites = siteSums.filter((s) => {
      const sName = (s.site.name || '').toLowerCase();
      const cName = (s.site.clientName || '').toLowerCase();
      return (
        (sName && (lower.includes(sName) || sName.split(/\s+/).some((w) => w.length >= 3 && lower.includes(w)))) ||
        (cName && (lower.includes(cName) || cName.split(/\s+/).some((w) => w.length >= 3 && lower.includes(w))))
      );
    });

    const isAtt = /(attendance|haziri|hajari|haajari|present|absent|half|ot|overtime|हाजिरी|हजेरी|ಹಾಜರಿ|kelsa)/i.test(lower);
    const isMat = /(material|materials|stock|indent|saman|samanu|pending|delivered|used|सामान|ಸಾಮಾನು)/i.test(lower);
    const isInv = /(invoice|invoices|bill|billed|quotation|proforma|performa|बिल)/i.test(lower);
    const isPay = /(payment|payments|advance|advances|paid|received|c\/o|udhar|paisa|paise|duddu|dabbulu|पैसे|उधार|bhugtan)/i.test(lower);
    const isBal = /(balance|wages|salary|earned|baki|baaki|sampalam|बैलेंस|बाकी|ಬಾಕಿ)/i.test(lower);
    const isSketch = /(sketch|sketches|drawing|drawings|plan|plans|naksha)/i.test(lower);
    const isSiteWord = /(site|sites|client|clients|project|summary|villa)/i.test(lower);
    const isCarpWord = /(carpenter|carpenters|worker|workers|karigar|staff|team|all)/i.test(lower);

    let html = '';
    let waText = '';

    // 1. Specific Carpenter matched
    if (matchedCarps.length > 0 && !isMat && !isInv) {
      matchedCarps.slice(0, 3).forEach((cs) => {
        const c = cs.carpenter;
        const recentAtt = state.attendance
          .filter((a) => a.carpenterId === c.id && (!dateIso || a.date === dateIso))
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
          .slice(0, 5);
        html += `
          <div class="agent-card">
            <div class="agent-card-title">👷 ${esc(c.name)} <span style="font-weight:500;font-size:0.76rem;opacity:0.8;">(${esc(c.role || 'Carpenter')} • ${money(c.dailyRate)}/day)</span></div>
            <div class="agent-kv-grid">
              <div class="agent-kv"><span>Work Days / OT</span><strong>${cs.workDays} days • ${money(cs.otTotal)}</strong></div>
              <div class="agent-kv"><span>Total Earned</span><strong>${money(cs.totalEarned)}</strong></div>
              <div class="agent-kv"><span>Paid + Advance</span><strong>${money(cs.totalPaid + cs.totalAdvance)}</strong></div>
              <div class="agent-kv"><span>Net Balance</span><strong>${money(cs.netBalance)}</strong></div>
            </div>
            ${
              recentAtt.length
                ? `<ul class="agent-list">${recentAtt
                    .map((a) => {
                      const sName = findSite(a.siteId)?.name || '—';
                      return `<li>${fmtDate(a.date)} • <strong>${esc(a.status)}</strong> @ ${esc(sName)} (${money(a.earned)})</li>`;
                    })
                    .join('')}</ul>`
                : `<div class="agent-hint">No attendance entries${dateIso ? ` on ${fmtDate(dateIso)}` : ''}.</div>`
            }
            <div class="agent-card-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-open-carp="${esc(c.id)}">Open Full Details</button>
              <button type="button" class="btn btn-teal btn-sm" data-wa-carp="${esc(c.id)}">💬 WhatsApp Status</button>
            </div>
          </div>`;
        waText = buildCarpenterStatusWhatsAppText(c.id);
      });
      return { html, waText };
    }

    // 2. Specific Site matched
    if (matchedSites.length > 0 && !isCarpWord) {
      matchedSites.slice(0, 3).forEach((ss) => {
        const s = ss.site;
        const invStats = getSiteInvoiceStats(s);
        const siteMats = (state.materialRequests || []).filter((m) => m.siteId === s.id);
        const pendingMats = siteMats.filter((m) => (m.status || 'Requested') === 'Requested').length;
        html += `
          <div class="agent-card">
            <div class="agent-card-title">🏠 ${esc(s.name)}${s.clientName ? ` — ${esc(s.clientName)}` : ''}</div>
            <div class="agent-kv-grid">
              <div class="agent-kv"><span>Client Advances</span><strong>${money(ss.advancesReceived)}</strong></div>
              <div class="agent-kv"><span>Labor Cost</span><strong>${money(ss.laborCost)}</strong></div>
              <div class="agent-kv"><span>Total Billed</span><strong>${money(invStats.totalBilled)}</strong></div>
              <div class="agent-kv"><span>Bill Balance</span><strong>${money(invStats.billBalance)}</strong></div>
            </div>
            <div class="agent-hint">Materials: ${siteMats.length} entries (${pendingMats} pending).</div>
            <div class="agent-card-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-open-site="${esc(s.id)}">Open Site Details</button>
              <button type="button" class="btn btn-amber btn-sm" data-open-site-materials="${esc(s.id)}">🧱 Site Materials</button>
            </div>
          </div>`;
        waText = `Site Summary: ${s.name}\nClient Advances: ${money(ss.advancesReceived)}\nLabor Cost: ${money(ss.laborCost)}\nTotal Billed: ${money(invStats.totalBilled)}\nBill Balance: ${money(invStats.billBalance)}`;
      });
      return { html, waText };
    }

    // 3. Date or Attendance query
    if (dateIso || (isAtt && !isBal && !isMat && !isInv)) {
      const targetDate = dateIso || todayISO();
      const rows = state.attendance.filter((a) => a.date === targetDate);
      const present = rows.filter((a) => a.status === 'P').length;
      const half = rows.filter((a) => a.status === 'H').length;
      const absent = rows.filter((a) => a.status === 'A').length;
      const totalEarned = rows.reduce((sum, a) => sum + num(a.earned), 0);
      html = `
        <div class="agent-card">
          <div class="agent-card-title">📅 Attendance — ${fmtDate(targetDate)} (${dayLabel(targetDate)})</div>
          <div class="agent-kv-grid">
            <div class="agent-kv"><span>Present / Half / Absent</span><strong>${present} P / ${half} H / ${absent} A</strong></div>
            <div class="agent-kv"><span>Total Wages</span><strong>${money(totalEarned)}</strong></div>
          </div>
          ${
            rows.length
              ? `<ul class="agent-list">${rows
                  .slice(0, 12)
                  .map((a) => {
                    const cName = findCarpenter(a.carpenterId)?.name || 'Unknown';
                    const sName = findSite(a.siteId)?.name || '—';
                    return `<li><button type="button" class="name-link" data-open-carp="${esc(a.carpenterId)}">${esc(cName)}</button>: <strong>${esc(a.status)}</strong> @ ${esc(sName)} (${money(a.earned)})</li>`;
                  })
                  .join('')}</ul>`
              : `<div class="agent-hint">No attendance saved for ${fmtDate(targetDate)}.</div>`
          }
          <div class="agent-card-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-open-date="${esc(targetDate)}">Open Date Sheet</button>
            <button type="button" class="btn btn-teal btn-sm" data-wa-date="${esc(targetDate)}">💬 WhatsApp Report</button>
          </div>
        </div>`;
      waText = buildAttendanceReportWhatsAppText(targetDate);
      return { html, waText };
    }

    // 4. Materials / Stock query
    if (isMat) {
      const wantPending = /(pending|requested|request|need|required)/i.test(lower);
      const wantDelivered = /(delivered|stock|in stock)/i.test(lower);
      const wantUsed = /(used|consumed)/i.test(lower);
      const allMats = (state.materialRequests || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      const filtered = allMats.filter((m) => {
        const st = m.status || 'Requested';
        if (wantPending) return st === 'Requested';
        if (wantDelivered) return st === 'Delivered';
        if (wantUsed) return st === 'Used';
        return true;
      });
      const label = wantPending ? 'Pending Material Requests' : wantDelivered ? 'Delivered / In-Stock Materials' : wantUsed ? 'Used Materials' : 'All Material Requests';
      html = `
        <div class="agent-card">
          <div class="agent-card-title">🧱 ${label} (${filtered.length})</div>
          ${
            filtered.length
              ? `<ul class="agent-list">${filtered
                  .slice(0, 12)
                  .map((m) => {
                    const sName = findSite(m.siteId)?.name || 'Site';
                    return `<li><strong>${esc(m.name)}</strong>${m.spec ? ` (${esc(m.spec)})` : ''} — ${num(m.qty)} ${esc(m.unit || 'Nos')} • <em>${esc(m.status || 'Requested')}</em> @ ${esc(sName)} (${fmtDate(m.date)})</li>`;
                  })
                  .join('')}</ul>`
              : `<div class="agent-hint">No matching material entries found.</div>`
          }
        </div>`;
      waText = filtered
        .slice(0, 15)
        .map((m, i) => `${i + 1}. ${m.name}${m.spec ? ' (' + m.spec + ')' : ''} - ${num(m.qty)} ${m.unit || 'Nos'} [${m.status || 'Requested'}] (${findSite(m.siteId)?.name || 'Site'})`)
        .join('\n');
      return { html, waText };
    }

    // 5. Invoices / Quotations query
    if (isInv) {
      const invs = (state.invoices || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      const totalBilled = invs
        .filter((i) => (i.docType || 'INVOICE') === 'INVOICE')
        .reduce((sum, i) => sum + num(i.subtotal), 0);
      html = `
        <div class="agent-card">
          <div class="agent-card-title">🧾 Saved Invoices &amp; Quotations (${invs.length})</div>
          <div class="agent-kv-grid">
            <div class="agent-kv"><span>Total Final Invoices</span><strong>${money(totalBilled)}</strong></div>
            <div class="agent-kv"><span>Records</span><strong>${invs.length} docs</strong></div>
          </div>
          ${
            invs.length
              ? `<ul class="agent-list">${invs
                  .slice(0, 10)
                  .map((i) => `<li><strong>${esc(i.invNumber || 'INV')}</strong> (${esc(i.docType || 'INVOICE')}) • ${esc(i.clientName || 'Client')} • ${fmtDate(i.date)} • Total: <strong>${money(i.subtotal)}</strong> • Due: <strong>${money(i.balanceDue)}</strong></li>`)
                  .join('')}</ul>`
              : `<div class="agent-hint">No saved invoices yet.</div>`
          }
        </div>`;
      waText = invs
        .slice(0, 10)
        .map((i) => `${i.invNumber} | ${i.clientName || 'Client'} | ${fmtDate(i.date)} | Total ${money(i.subtotal)} | Due ${money(i.balanceDue)}`)
        .join('\n');
      return { html, waText };
    }

    // 6. Payments / Client Advances query
    if (isPay) {
      const totalClientAdv = (state.clientAdvances || []).reduce((s, a) => s + num(a.amount), 0);
      const totalWagesPaid = (state.wagePayments || []).reduce((s, p) => s + num(p.amount), 0);
      const totalCarpAdv = (state.carpenterAdvances || []).reduce((s, a) => s + num(a.amount), 0);
      const recentClient = (state.clientAdvances || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 8);
      html = `
        <div class="agent-card">
          <div class="agent-card-title">💵 Payments &amp; Advances Overview</div>
          <div class="agent-kv-grid">
            <div class="agent-kv"><span>Client Advances</span><strong>${money(totalClientAdv)}</strong></div>
            <div class="agent-kv"><span>Wages Paid</span><strong>${money(totalWagesPaid)}</strong></div>
            <div class="agent-kv"><span>Carpenter Advances</span><strong>${money(totalCarpAdv)}</strong></div>
            <div class="agent-kv"><span>Client Entries</span><strong>${(state.clientAdvances || []).length}</strong></div>
          </div>
          ${
            recentClient.length
              ? `<ul class="agent-list">${recentClient
                  .map((ca) => {
                    const sName = findSite(ca.siteId)?.name || 'Site';
                    const meta = [ca.receivedFrom ? `From: ${ca.receivedFrom}` : '', ca.careOf ? `C/o: ${ca.careOf}` : ''].filter(Boolean).join(' • ');
                    return `<li>${fmtDate(ca.date)} • <strong>${esc(sName)}</strong>: <strong>${money(ca.amount)}</strong>${meta ? ` (${esc(meta)})` : ''}</li>`;
                  })
                  .join('')}</ul>`
              : `<div class="agent-hint">No client advance entries recorded.</div>`
          }
        </div>`;
      waText = `Payments Summary\nClient Advances: ${money(totalClientAdv)}\nWages Paid: ${money(totalWagesPaid)}\nCarpenter Advances: ${money(totalCarpAdv)}`;
      return { html, waText };
    }

    // 7. Sketches / Plans
    if (isSketch) {
      const sks = (state.designSketches || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      html = `
        <div class="agent-card">
          <div class="agent-card-title">📐 Design Sketches &amp; Plans (${sks.length})</div>
          ${
            sks.length
              ? `<ul class="agent-list">${sks
                  .slice(0, 10)
                  .map((sk) => `<li><strong>${esc(sk.workTitle || sk.fileName || 'Plan')}</strong> • ${esc(sk.clientName || findSite(sk.siteId)?.name || 'Site')} (${fmtDate(sk.date)})</li>`)
                  .join('')}</ul>`
              : `<div class="agent-hint">No design sketches uploaded yet.</div>`
          }
        </div>`;
      return { html, waText: '' };
    }

    // 8. Site Summary
    if (isSiteWord) {
      html = `
        <div class="agent-card">
          <div class="agent-card-title">🏠 All Sites Summary (${siteSums.length})</div>
          ${
            siteSums.length
              ? `<ul class="agent-list">${siteSums
                  .map((ss) => {
                    const invStats = getSiteInvoiceStats(ss.site);
                    return `<li><button type="button" class="name-link" data-open-site="${esc(ss.site.id)}">${esc(ss.site.name)}</button> — Adv: <strong>${money(ss.advancesReceived)}</strong> • Labor: <strong>${money(ss.laborCost)}</strong> • Billed: <strong>${money(invStats.totalBilled)}</strong> • Due: <strong>${money(invStats.billBalance)}</strong></li>`;
                  })
                  .join('')}</ul>`
              : `<div class="agent-hint">No sites added yet.</div>`
          }
        </div>`;
      waText = siteSums.map((ss) => `${ss.site.name}: Adv ${money(ss.advancesReceived)}, Labor ${money(ss.laborCost)}`).join('\n');
      return { html, waText };
    }

    // 9. Carpenter Balances / List
    if (isBal || isCarpWord) {
      const totalNet = carpSums.reduce((s, cs) => s + cs.netBalance, 0);
      html = `
        <div class="agent-card">
          <div class="agent-card-title">👷 Carpenters Balance Summary (${carpSums.length}) • Total Net: ${money(totalNet)}</div>
          ${
            carpSums.length
              ? `<ul class="agent-list">${carpSums
                  .map((cs) => `<li><button type="button" class="name-link" data-open-carp="${esc(cs.carpenter.id)}">${esc(cs.carpenter.name)}</button> — Earned: ${money(cs.totalEarned)} • Net Bal: <strong>${money(cs.netBalance)}</strong></li>`)
                  .join('')}</ul>`
              : `<div class="agent-hint">No carpenters added yet.</div>`
          }
        </div>`;
      waText = carpSums.map((cs) => `${cs.carpenter.name}: Net Balance ${money(cs.netBalance)}`).join('\n');
      return { html, waText };
    }

    // 10. Help / Fallback
    return {
      html: `
        <div class="agent-card">
          <div class="agent-card-title">🤖 I searched for "${esc(query)}"</div>
          <div class="agent-hint">
            Try asking by name, site, date, or keyword in any language:<br />
            • <strong>Carpenter:</strong> <em>"Raju balance"</em>, <em>"Suresh"</em>, <em>"all carpenters"</em><br />
            • <strong>Site:</strong> <em>"Villa 101"</em>, <em>"site summary"</em><br />
            • <strong>Attendance:</strong> <em>"today attendance"</em>, <em>"aaj ki haziri"</em>, <em>"21/12/2026"</em><br />
            • <strong>Materials / Invoices / Payments:</strong> <em>"pending materials"</em>, <em>"saved invoices"</em>, <em>"client advances"</em>
          </div>
        </div>`,
      waText: ''
    };
  }

  function initDataAgent() {
    const drawer = $('agentDrawer');
    const openBtn = $('openAgentBtn');
    const topOpenBtn = $('topbarAgentBtn');
    const closeBtn = $('closeAgentBtn');
    const form = $('agentForm');
    const input = $('agentInput');
    const micBtn = $('agentMicBtn');
    const langSel = $('agentLangSelect');
    const messages = $('agentMessages');
    const chips = $('agentChips');
    if (!drawer || !form || !input || !messages) return;

    function toggleAgent(forceOpen) {
      const next = typeof forceOpen === 'boolean' ? forceOpen : !drawer.classList.contains('open');
      drawer.classList.toggle('open', next);
      drawer.setAttribute('aria-hidden', next ? 'false' : 'true');
      if (next) setTimeout(() => input.focus(), 60);
    }

    if (openBtn) openBtn.addEventListener('click', () => toggleAgent());
    if (topOpenBtn) topOpenBtn.addEventListener('click', () => toggleAgent(true));
    if (closeBtn) closeBtn.addEventListener('click', () => toggleAgent(false));

    function appendMessage(role, innerHtml, waText) {
      const wrap = document.createElement('div');
      wrap.className = `agent-msg ${role}`;
      const bubble = document.createElement('div');
      bubble.className = 'agent-bubble';
      bubble.innerHTML = innerHtml;
      if (role === 'bot' && waText) {
        const bar = document.createElement('div');
        bar.className = 'agent-card-actions';
        const waBtn = document.createElement('button');
        waBtn.type = 'button';
        waBtn.className = 'btn btn-teal btn-sm';
        waBtn.textContent = '💬 Send on WhatsApp';
        waBtn.addEventListener('click', () => openWhatsApp(waText));
        bar.appendChild(waBtn);
        bubble.appendChild(bar);
      }
      wrap.appendChild(bubble);
      messages.appendChild(wrap);
      messages.scrollTop = messages.scrollHeight;
    }

    function submitAgentQuery(text) {
      const q = String(text || '').trim();
      if (!q) return;
      appendMessage('user', esc(q));
      const res = runAppDataAgent(q);
      appendMessage('bot', res.html, res.waText);
      input.value = '';
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submitAgentQuery(input.value);
    });

    if (chips) {
      chips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-agent-query]');
        if (!chip) return;
        submitAgentQuery(chip.dataset.agentQuery);
      });
    }

    // Voice recognition in any selected language
    let activeRec = null;
    if (micBtn) {
      micBtn.addEventListener('click', () => {
        const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRec) {
          showToast('Voice input is not supported in this browser. Please type your query.');
          return;
        }
        if (activeRec) {
          try { activeRec.stop(); } catch (_) {}
          return;
        }
        const rec = new SpeechRec();
        activeRec = rec;
        rec.lang = langSel ? langSel.value : 'en-IN';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        micBtn.classList.add('listening');
        micBtn.title = 'Listening... Click to stop';

        rec.onresult = (ev) => {
          const spoken = ev.results?.[0]?.[0]?.transcript || '';
          if (spoken) {
            input.value = spoken;
            submitAgentQuery(spoken);
          }
        };
        rec.onerror = (ev) => {
          showToast(`Voice error: ${ev.error || 'Could not hear audio'}`);
        };
        rec.onend = () => {
          activeRec = null;
          micBtn.classList.remove('listening');
          micBtn.title = 'Speak in selected language';
        };
        try {
          rec.start();
        } catch (err) {
          activeRec = null;
          micBtn.classList.remove('listening');
          showToast('Could not start microphone.');
        }
      });
    }
  }

  function init() {
    try {
      if (localStorage.getItem('carpenter_night_mode') === '1') {
        document.body.classList.add('night-mode');
        if ($('nightModeToggle')) $('nightModeToggle').setAttribute('aria-pressed', 'true');
      }
      if (localStorage.getItem('carpenter_sidebar_collapsed') === '1') {
        document.querySelector('.app-shell')?.classList.add('sidebar-collapsed');
      }
    } catch (_) {}
    enableSpellcheckAndCapitalization();
    initDataAgent();
    $('attDate').value = todayISO();
    $('clientAdvDate').value = todayISO();
    $('payDate').value = todayISO();
    $('advDate').value = todayISO();
    $('weekStart').value = currentWeekMondayISO();
    $('weekEnd').value = currentWeekSundayISO();
    if ($('matDate')) $('matDate').value = todayISO();
    if ($('matIndentDate')) $('matIndentDate').value = todayISO();
    $('invDate').value = todayISO();
    $('invNumber').value = `INV-${todayISO().replace(/-/g, '')}-01`;

    loadMetaFromUrlAndStorage();
    preloadVmLogoForPdf();
    loadLocalData();
    pruneTypingPrefixJunk();
    seedDefaultMaterials();
    loadDraftFromDate($('attDate').value);
    restoreInvoiceDraft();
    if (!$('invNumber').value.trim() || isDuplicateInvoiceNumber($('invNumber').value)) {
      $('invNumber').value = getNextInvoiceNumber($('invDocType') ? $('invDocType').value : 'INVOICE');
    }
    bindEvents();
    renderAll();

    if (cloudDbUrl && activePin !== 'default') {
      downloadFromCloud({ silent: true });
    } else if (activePin !== 'default') {
      setSyncStatus('', `PIN: ${activePin} (Local)`);
    } else {
      setSyncStatus('', 'Local Mode');
    }

    if ($('forceUpdateAppBtn')) {
      $('forceUpdateAppBtn').addEventListener('click', async () => {
        try {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister()));
          }
        } catch {}
        const u = new URL(window.location.href);
        u.searchParams.set('v', String(Date.now()));
        window.location.replace(u.toString());
      });
    }

    if ('serviceWorker' in navigator) {
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      });
      navigator.serviceWorker
        .register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    }
  }

  init();
})();
