/* Administrator command center */
(function () {
  'use strict';

  const { icon, escape: e, api, toast, modal, closeModal } = window.APIPS;

  const state = {
    me: null,
    stats: null,
    users: [],
    licenses: [],
    versions: [],
    downloads: [],
    queue: { stage1: [], stage2: [], apiSetup: [] },
    settings: null,
    plans: [],
    statuses: [],
    logs: [],
    tab: 'subscribers',
  };

  const TAB_META = {
    subscribers: ['Subscriber control', 'Approve payments, unlock access and manage licenses.'],
    vault: ['License vault', 'Issue, activate, reset and revoke subscriber keys.'],
    apk: ['APK manager', 'Publish private builds and audit gated downloads.'],
    payments: ['Payment queues', 'Review entry payments, security upgrade proofs and API setup fees.'],
    plans: ['Plans manager', 'Create custom plans and edit names, prices, durations and descriptions.'],
    settings: ['Plans & charges', 'Pricing, API setup fee, messages, wallets and custom status labels.'],
    logs: ['Audit trail', 'Every access change, license event and APK action.'],
  };

  const $ = (sel) => document.querySelector(sel);

  /* ------------------------------------------------------------ boot */

  async function init() {
    bindStaticEvents();
    const today = new Date().toISOString().slice(0, 10);
    const release = $('#apkRelease');
    if (release) release.value = today;

    try {
      const data = await api('/api/me');
      if (data.user.role !== 'admin') {
        showDenied();
        return;
      }
      state.me = data.user;
      $('#adminEmail').textContent = data.user.email;
      $('#adminAvatar').textContent = window.APIPS.initials(data.user.email);
      $('#adminShell').hidden = false;
      await loadAll(true);
    } catch (err) {
      if (err.status !== 401) toast(err.message || 'Could not load the command center.', 'error');
      showDenied();
    } finally {
      $('#bootScreen').hidden = true;
    }
  }

  function showDenied() {
    $('#deniedView').hidden = false;
    $('#adminShell').hidden = true;
    $('#bootScreen').hidden = true;
  }

  async function loadAll(silent) {
    try {
      const [stats, users, licenses, apk, downloads, queue, settings, logs] = await Promise.all([
        api('/api/admin/stats'),
        api('/api/admin/users'),
        api('/api/admin/licenses'),
        api('/api/admin/apk'),
        api('/api/admin/downloads?limit=100'),
        api('/api/admin/payment-queue'),
        api('/api/admin/settings'),
        api('/api/admin/logs?limit=200'),
      ]);
      state.stats = stats;
      state.users = users.users;
      state.licenses = licenses.licenses;
      state.versions = apk.versions;
      state.downloads = downloads.downloads;
      state.queue = queue;
      state.settings = settings.settings;
      state.plans = settings.plans;
      state.statuses = settings.statuses;
      state.logs = logs.logs;
      renderAll();
      if (!silent) toast('Command center refreshed.', 'success');
    } catch (err) {
      toast(err.message || 'Could not refresh data.', 'error');
    }
  }

  /* ------------------------------------------------------------ events */

  function bindStaticEvents() {
    document.querySelectorAll('.sidebar-nav [data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('#refreshBtn').addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      window.APIPS.setLoading(btn, true, 'Refreshing…');
      await loadAll(true);
      window.APIPS.setLoading(btn, false);
    });

    $('#adminLogout').addEventListener('click', async () => {
      try {
        await api('/api/auth/logout', { method: 'POST', body: {} });
      } catch {}
      window.location.href = '/';
    });

    $('#subscriberSearch').addEventListener('input', window.APIPS.debounce(renderUsers, 180));
    $('#subscriberStatus').addEventListener('change', renderUsers);
    $('#licenseSearch').addEventListener('input', window.APIPS.debounce(renderLicenses, 180));
    $('#licenseStatus').addEventListener('change', renderLicenses);
    $('#logSearch').addEventListener('input', window.APIPS.debounce(renderLogs, 180));
    $('#billingForm').addEventListener('submit', saveBilling);
    $('#messagesForm').addEventListener('submit', saveMessages);
    $('#statusForm').addEventListener('submit', createCustomStatus);
    $('#planCreateForm').addEventListener('submit', handleCreatePlan);

    $('#generateForm').addEventListener('submit', handleGenerate);
    $('#bulkForm').addEventListener('submit', handleBulkGenerate);
    $('#apkForm').addEventListener('submit', handleApkUpload);
    $('#apkFile').addEventListener('change', () => {
      const file = $('#apkFile').files[0];
      $('#apkFileName').textContent = file ? file.name : 'Choose an .apk file';
      $('#apkDrop').classList.toggle('has-file', Boolean(file));
    });

    document.addEventListener('click', (event) => {
      const copy = event.target.closest('[data-copy]');
      if (copy) window.APIPS.copy(copy.dataset.copy, copy.dataset.copyMessage || 'Copied');
    });

    $('#adminShell').addEventListener('click', handleShellClick);
    $('#adminShell').addEventListener('submit', handleShellSubmit);
  }

  function switchTab(tab) {
    if (!TAB_META[tab]) return;
    state.tab = tab;
    document.querySelectorAll('.sidebar-nav [data-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tab}`);
    });
    const [title, subtitle] = TAB_META[tab];
    $('#adminTitle').textContent = title;
    $('#adminSubtitle').textContent = subtitle;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleShellClick(event) {
    const userAction = event.target.closest('[data-user-action]');
    if (userAction) {
      const id = Number(userAction.dataset.userId);
      const action = userAction.dataset.userAction;
      if (action === 'unlock') return changeStatus(id, 'ACTIVE_UNLOCKED');
      if (action === 'lock') return changeStatus(id, 'LOCKED_SUSPENDED');
      if (action === 'pending') return changeStatus(id, 'PENDING_PAYMENT');
      if (action === 'license') return openLicenseModal(id);
      if (action === 'status') return openStatusModal(id);
      if (action === 'stage2') return openStage2Modal(id);
      if (action === 'plan') return openPlanModal(id);
      if (action === 'apisetup') return openApiSetupModal(id);
    }

    const apiSetupReview = event.target.closest('[data-api-setup-review]');
    if (apiSetupReview) return openApiSetupModal(Number(apiSetupReview.dataset.userId));

    const licenseAction = event.target.closest('[data-license-action]');
    if (licenseAction) {
      const id = Number(licenseAction.dataset.licenseId);
      const action = licenseAction.dataset.licenseAction;
      if (action === 'activate') return licenseActionCall(id, 'activate');
      if (action === 'reset') return licenseActionCall(id, 'reset-hwid');
      if (action === 'revoke') return licenseActionCall(id, 'revoke');
      if (action === 'assign') return openAssignModal(id);
    }

    const publish = event.target.closest('[data-publish-apk]');
    if (publish) return publishApk(Number(publish.dataset.publishApk));

    const editApk = event.target.closest('[data-edit-apk]');
    if (editApk) return openApkEditModal(Number(editApk.dataset.editApk));


    const deleteStatus = event.target.closest('[data-delete-status]');
    if (deleteStatus) return deleteCustomStatus(Number(deleteStatus.dataset.deleteStatus));
  }

  /* ------------------------------------------------------------ render */

  function renderAll() {
    renderKpis();
    renderUsers();
    renderLicenses();
    renderVersions();
    renderDownloads();
    renderPayments();
    renderPlans();
    renderSettings();
    renderLogs();
    renderUserSelect();
    $('#navSubscribers').textContent = state.stats ? state.stats.totalSubscribers : state.users.length;
    $('#navLicenses').textContent = state.licenses.length;
    $('#navPayments').textContent =
      (state.queue.stage1 || []).length +
      (state.queue.stage2 || []).length +
      (state.queue.apiSetup || []).filter((user) => user.apiSetup && user.apiSetup.status === 'PENDING_REVIEW').length;
  }

  function renderKpis() {
    const s = state.stats || {};
    const cards = [
      { label: 'Total subscribers', value: s.totalSubscribers ?? 0, sub: 'Registered accounts', icon: 'users', tone: 'blue' },
      { label: 'Active & unlocked', value: s.active ?? 0, sub: 'Full portal access', icon: 'unlock', tone: 'emerald' },
      {
        label: 'Pending payment',
        value: (s.pending ?? 0) + (s.underReview ?? 0),
        sub: `${s.underReview ?? 0} under review`,
        icon: 'clock',
        tone: 'amber',
      },
      { label: 'Locked out', value: s.locked ?? 0, sub: 'Suspended accounts', icon: 'ban', tone: 'red' },
      { label: 'Active licenses', value: s.activeLicenses ?? 0, sub: `${s.totalDownloads ?? 0} APK downloads`, icon: 'key', tone: 'violet' },
    ];
    $('#kpiGrid').innerHTML = cards
      .map(
        (c) => `
        <div class="kpi ${c.tone}">
          <div class="kpi-top">${icon(c.icon)}<span>${e(c.label)}</span></div>
          <div class="kpi-value">${e(String(c.value))}</div>
          <div class="kpi-sub">${e(c.sub)}</div>
        </div>`
      )
      .join('');
  }

  function filteredUsers() {
    const q = $('#subscriberSearch').value.trim().toLowerCase();
    const status = $('#subscriberStatus').value;
    return state.users.filter((user) => {
      if (status && user.status !== status) return false;
      if (!q) return true;
      return [user.email, user.plan, user.planName, user.status, user.stage2 && user.stage2.status, user.displayStatus && user.displayStatus.label, user.paymentRef, user.license && user.license.key]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }

  function renderUsers() {
    const users = filteredUsers();
    const summary = $('#subscriberSummary');
    if (summary) {
      summary.textContent = `${state.users.length} subscriber${state.users.length === 1 ? '' : 's'} · showing ${users.length}`;
    }
    const tbody = $('#subscriberRows');
    if (!tbody) return;
    if (!users.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="table-empty">${icon('users')}<div>No subscribers match this view.</div></td></tr>`;
      return;
    }
    tbody.innerHTML = users
      .map((user) => {
        const license = user.license;
        const resetPending = user.resetRequest && user.resetRequest.status === 'PENDING';
        const ref = user.paymentRef
          ? `<span class="cell-key" title="${e(user.paymentRef)}">${e(user.paymentRef.length > 18 ? `${user.paymentRef.slice(0, 16)}…` : user.paymentRef)}</span>
             <div class="cell-sub">${e(user.paymentMethod || '')}</div>
             ${user.hasReceipt ? `<a class="receipt-link" href="/api/admin/users/${user.id}/receipt" target="_blank" rel="noopener">${icon('receipt')} View receipt</a>` : ''}`
          : `<span class="muted-cell">No proof submitted</span>`;

        const licenseCell = license
          ? `<span class="cell-key">${e(license.key || license.keyMasked || '')}</span>
             <div class="cell-sub">${e(license.status)} · ${e(license.durationLabel)}</div>`
          : `<span class="muted-cell">No license issued</span>`;

        const actions = [];
        if (user.status !== 'ACTIVE_UNLOCKED') {
          actions.push(`<button class="btn btn-success btn-xs" type="button" data-user-action="unlock" data-user-id="${user.id}">${icon('unlock')} Unlock</button>`);
        }
        if (user.status !== 'LOCKED_SUSPENDED') {
          actions.push(`<button class="btn btn-danger btn-xs" type="button" data-user-action="lock" data-user-id="${user.id}">${icon('lock')} Lock</button>`);
        }
        if (user.status !== 'PENDING_PAYMENT') {
          actions.push(`<button class="btn btn-ghost btn-xs" type="button" data-user-action="pending" data-user-id="${user.id}">Mark pending</button>`);
        }
        actions.push(`<button class="btn btn-ghost btn-xs" type="button" data-user-action="license" data-user-id="${user.id}">${icon('key')} License</button>`);
        actions.push(`<button class="btn btn-ghost btn-xs" type="button" data-user-action="status" data-user-id="${user.id}">${icon('settings')} Label</button>`);
        if (user.status === 'ACTIVE_UNLOCKED') {
          actions.push(`<button class="btn btn-ghost btn-xs" type="button" data-user-action="stage2" data-user-id="${user.id}">${icon('shield')} Step 2</button>`);
        }
        actions.push(`<button class="btn btn-ghost btn-xs" type="button" data-user-action="plan" data-user-id="${user.id}">${icon('layers')} Plan</button>`);
        actions.push(`<button class="btn btn-ghost btn-xs" type="button" data-user-action="apisetup" data-user-id="${user.id}">${icon('cpu')} API setup</button>`);
        const stageLabel = user.currentStage === 'complete' ? 'Complete' : user.currentStage === 'stage2' ? 'Stage 2 of 2' : 'Stage 1 of 2';
        const stage2Label = user.stage2 ? String(user.stage2.status).replace(/_/g, ' ') : '—';
        const accessBadge = user.displayStatus
          ? `<span class="badge badge-${e(user.displayStatus.tone)}"><span class="dot"></span>${e(user.displayStatus.label)}</span>`
          : window.APIPS.badge(user.status);

        return `
          <tr>
            <td data-label="Subscriber">
              <div class="cell-main">${e(user.email)}</div>
              <div class="cell-sub">Joined ${e(window.APIPS.fmtDate(user.createdAt))} · ${user.downloads} download${user.downloads === 1 ? '' : 's'}</div>
            </td>
            <td data-label="Plan">
              <div>${e(user.planName || '—')}</div>
              <div class="cell-sub">${user.planPrice ? `$${Number(user.planPrice).toFixed(2)} ${e(user.paymentCurrency || 'USD')}` : 'No plan selected'}</div>
            </td>
            <td data-label="Stage"><div>${stageLabel}</div><div class="cell-sub">${e(stage2Label)}</div></td>
            <td data-label="Payment proof">${ref}</td>
            <td data-label="License">${licenseCell}</td>
            <td data-label="Access">
              ${accessBadge}
              ${user.apiSetup && user.apiSetup.status !== 'NOT_SUBMITTED' ? `<div class="cell-sub">API setup: ${e(user.apiSetup.statusLabel || user.apiSetup.status)}</div>` : ''}
              <div class="cell-sub">Lock status: ${user.locked ? 'Locked' : 'Unlocked'}</div>
              ${resetPending ? `<div class="cell-sub" style="color:#fcd34d">${icon('phone')} Reset requested</div>` : ''}
            </td>
            <td class="cell-actions" data-label="Actions"><div class="actions">${actions.join('')}</div></td>
          </tr>`;
      })
      .join('');
  }

  function filteredLicenses() {
    const q = $('#licenseSearch').value.trim().toLowerCase();
    const status = $('#licenseStatus').value;
    return state.licenses.filter((license) => {
      if (status && license.status !== status) return false;
      if (!q) return true;
      return [license.key, license.keyMasked, license.userEmail, license.status, license.notes]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }

  function renderLicenses() {
    const licenses = filteredLicenses();
    const summary = $('#licenseSummary');
    if (summary) {
      summary.textContent = `${state.licenses.length} key${state.licenses.length === 1 ? '' : 's'} issued · showing ${licenses.length}`;
    }
    const tbody = $('#licenseRows');
    if (!tbody) return;
    if (!licenses.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="table-empty">${icon('key')}<div>No license keys match this view.</div></td></tr>`;
      return;
    }
    tbody.innerHTML = licenses
      .map((license) => {
        const actions = [];
        if (license.status !== 'ACTIVE' && license.status !== 'REVOKED') {
          actions.push(`<button class="btn btn-success btn-xs" type="button" data-license-action="activate" data-license-id="${license.id}">${icon('zap')} Activate</button>`);
        }
        if (license.status !== 'REVOKED') {
          actions.push(`<button class="btn btn-ghost btn-xs" type="button" data-license-action="reset" data-license-id="${license.id}" title="Reset device HWID">${icon('refresh')} Reset</button>`);
          actions.push(`<button class="btn btn-danger btn-xs" type="button" data-license-action="revoke" data-license-id="${license.id}" title="Revoke license">${icon('ban')} Revoke</button>`);
        }
        if (!license.userId) {
          actions.push(`<button class="btn btn-ghost btn-xs" type="button" data-license-action="assign" data-license-id="${license.id}">Assign</button>`);
        }
        return `
          <tr>
            <td data-label="License key"><span class="cell-key">${e(license.key || license.keyMasked)}</span><div class="cell-sub">${e(license.createdBy || 'system')}</div></td>
            <td data-label="Assigned to">${license.userEmail ? `<div class="cell-main">${e(license.userEmail)}</div>` : '<span class="pill">Unassigned</span>'}</td>
            <td data-label="Duration">${e(license.durationLabel)}</td>
            <td data-label="State">${window.APIPS.licenseBadge(license.status)}</td>
            <td data-label="Device">${license.deviceBound ? `<span class="mono-cell">${e(license.deviceHwidMasked)}</span>` : '<span class="muted-cell">None</span>'}</td>
            <td data-label="Expires">${license.durationDays === 0 ? 'Lifetime' : license.expiresAt ? e(window.APIPS.fmtDate(license.expiresAt)) : '<span class="muted-cell">Not activated</span>'}</td>
            <td class="cell-actions" data-label="Actions"><div class="actions">${actions.join('')}</div></td>
          </tr>`;
      })
      .join('');
  }

  function renderUserSelect() {
    const select = $('#genUser');
    if (!select) return;
    const current = select.value;
    select.innerHTML =
      '<option value="">Select a subscriber…</option>' +
      state.users
        .map((user) => {
          const status = (window.APIPS.STATUS[user.status] || {}).label || user.status;
          return `<option value="${user.id}">${e(user.email)} — ${e(user.planName || 'No plan')} (${e(status)})</option>`;
        })
        .join('');
    if (current) select.value = current;
  }

  function renderVersions() {
    const tbody = $('#apkVersions');
    if (tbody) {
      if (!state.versions.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="table-empty">${icon('android')}<div>No builds uploaded yet.</div></td></tr>`;
      } else {
        tbody.innerHTML = state.versions
          .map(
            (v) => `
            <tr>
              <td data-label="Version"><span class="cell-key">${e(v.version)}</span><div class="cell-sub">${e(v.originalName || '')}</div></td>
              <td data-label="Size">${e(window.APIPS.fmtBytes(v.sizeBytes))}</td>
              <td data-label="Released">${e(window.APIPS.fmtDate(v.releasedAt))}</td>
              <td data-label="Downloads">${v.downloadCount}</td>
              <td data-label="State">${v.isActive ? '<span class="badge badge-emerald"><span class="dot"></span>Active</span>' : '<span class="badge badge-slate"><span class="dot"></span>Archived</span>'}</td>
              <td class="cell-actions" data-label="Action">
                <div class="actions">
                  <button class="btn btn-ghost btn-xs" type="button" data-edit-apk="${v.id}">${icon('settings')} Edit</button>
                  ${v.isActive
                    ? '<span class="muted-cell">Serving downloads</span>'
                    : `<button class="btn btn-primary btn-xs" type="button" data-publish-apk="${v.id}">${icon('play')} Publish</button>`}
                </div>
              </td>
            </tr>`
          )
          .join('');
      }
    }
    const summary = $('#apkSummary');
    if (summary) {
      const active = state.versions.find((v) => v.isActive);
      const countLabel = `${state.versions.length} build${state.versions.length === 1 ? '' : 's'}`;
      summary.textContent = active ? `${countLabel} · serving ${active.version}` : `${countLabel} · no active build`;
    }
  }

  function renderDownloads() {
    const tbody = $('#downloadRows');
    if (!tbody) return;
    if (!state.downloads.length) {
      tbody.innerHTML = `<tr><td colspan="3" class="table-empty">${icon('download')}<div>No downloads logged yet.</div></td></tr>`;
      return;
    }
    tbody.innerHTML = state.downloads
      .slice(0, 60)
      .map(
        (d) => `
        <tr>
          <td data-label="Subscriber"><div class="cell-main">${e(d.email)}</div></td>
          <td data-label="Build"><span class="cell-key">${e(d.version || '—')}</span></td>
          <td data-label="When" class="muted-cell">${e(window.APIPS.timeAgo(d.createdAt))}</td>
        </tr>`
      )
      .join('');
  }

  function logTone(action) {
    const a = String(action || '');
    if (a.includes('LOCKED') || a.includes('REVOKED') || a.includes('SUSPENDED')) return 'bad';
    if (a.includes('UNLOCKED') || a.includes('ACTIVATED') || a.includes('VERIFIED')) return 'good';
    if (a.includes('RESET') || a.includes('REQUESTED')) return 'warn';
    return 'info';
  }

  function renderPayments() {
    const stage1 = state.queue.stage1 || [];
    const stage2 = state.queue.stage2 || [];
    const s1 = $('#stage1QueueSummary');
    const s2 = $('#stage2QueueSummary');
    if (s1) s1.textContent = `${stage1.length} entry proof${stage1.length === 1 ? '' : 's'} waiting for approval.`;
    if (s2) s2.textContent = `${stage2.length} security upgrade proof${stage2.length === 1 ? '' : 's'} waiting for approval.`;
    const t1 = $('#stage1QueueRows');
    if (t1) {
      t1.innerHTML = stage1.length
        ? stage1.map((user) => `
          <tr>
            <td data-label="Subscriber"><div class="cell-main">${e(user.email)}</div><div class="cell-sub">${e(user.planName || '')}</div></td>
            <td data-label="Plan">${e(user.planName || '—')}<div class="cell-sub">$${Number(user.planPrice || 0).toFixed(2)}</div></td>
            <td data-label="Reference"><span class="cell-key">${e(user.paymentRef || '—')}</span></td>
            <td data-label="Receipt">${user.hasReceipt ? `<a class="receipt-link" href="/api/admin/users/${user.id}/receipt" target="_blank" rel="noopener">${icon('receipt')} View</a>` : '—'}</td>
            <td data-label="Submitted" class="muted-cell">${e(window.APIPS.fmtDateTime(user.paymentSubmittedAt))}</td>
            <td data-label="Action" class="cell-actions"><div class="actions">
              <button class="btn btn-success btn-xs" type="button" data-user-action="unlock" data-user-id="${user.id}">${icon('unlock')} Unlock</button>
              <button class="btn btn-danger btn-xs" type="button" data-user-action="pending" data-user-id="${user.id}">Reject</button>
            </div></td>
          </tr>`).join('')
        : `<tr><td colspan="6" class="table-empty">${icon('receipt')}<div>No entry proofs waiting.</div></td></tr>`;
    }
    const t2 = $('#stage2QueueRows');
    if (t2) {
      t2.innerHTML = stage2.length
        ? stage2.map((user) => `
          <tr>
            <td data-label="Subscriber"><div class="cell-main">${e(user.email)}</div><div class="cell-sub">${e(user.planName || '')}</div></td>
            <td data-label="Entry plan">${e(user.planName || '—')}</td>
            <td data-label="Amount">${user.stage2 && user.stage2.amount ? `${e(user.stage2.currency || '')} ${(Number(user.stage2.amount) / 100).toFixed(2)}` : '—'}</td>
            <td data-label="Reference"><span class="cell-key">${e(user.stage2 && user.stage2.ref || '—')}</span></td>
            <td data-label="Receipt">${user.stage2 && user.stage2.hasReceipt ? `<a class="receipt-link" href="/api/admin/users/${user.id}/stage2/receipt" target="_blank" rel="noopener">${icon('receipt')} View</a>` : '—'}</td>
            <td data-label="Action" class="cell-actions"><button class="btn btn-primary btn-xs" type="button" data-user-action="stage2" data-user-id="${user.id}">Review step 2</button></td>
          </tr>`).join('')
        : `<tr><td colspan="6" class="table-empty">${icon('shield')}<div>No security upgrade proofs waiting.</div></td></tr>`;
    }

    const apiSetup = state.queue.apiSetup || [];
    const pendingApiSetup = apiSetup.filter((user) => user.apiSetup && user.apiSetup.status === 'PENDING_REVIEW').length;
    const s3 = $('#apiSetupQueueSummary');
    if (s3) s3.textContent = `${pendingApiSetup} API setup proof${pendingApiSetup === 1 ? '' : 's'} pending · ${apiSetup.length} submission${apiSetup.length === 1 ? '' : 's'} on record.`;
    const t3 = $('#apiSetupQueueRows');
    if (t3) {
      if (!apiSetup.length) {
        t3.innerHTML = `<tr><td colspan="7" class="table-empty">${icon('cpu')}<div>No API setup proofs submitted yet.</div></td></tr>`;
      } else {
        const tone = { PAID: 'emerald', PENDING_REVIEW: 'blue', REJECTED: 'red' };
        t3.innerHTML = apiSetup.map((user) => {
          const setup = user.apiSetup || {};
          const amountLabel = setup.amount != null ? `${(Number(setup.amount) / 100).toFixed(2)} USDT` : `${Number(state.settings && state.settings.apiSetup ? state.settings.apiSetup.price : 200).toFixed(2)} USDT`;
          const statusLabel = setup.statusLabel || String(setup.status || '').replace(/_/g, ' ');
          const badgeTone = tone[setup.status] || 'slate';
          return `
          <tr>
            <td data-label="Subscriber"><div class="cell-main">${e(user.email)}</div><div class="cell-sub">${e(user.planName || '—')}</div></td>
            <td data-label="Amount"><span class="cell-key">${amountLabel}</span></td>
            <td data-label="Reference"><span class="cell-key">${e(setup.ref || '—')}</span></td>
            <td data-label="Proof">${setup.hasProof ? `<a class="receipt-link" href="/api/admin/users/${user.id}/api-setup/proof" target="_blank" rel="noopener">${icon('receipt')} View</a>` : '—'}</td>
            <td data-label="Submitted" class="muted-cell">${e(window.APIPS.fmtDateTime(setup.submittedAt))}</td>
            <td data-label="Status"><span class="badge badge-${badgeTone}"><span class="dot"></span>${e(statusLabel)}</span>${setup.note ? `<div class="cell-sub">${e(setup.note)}</div>` : ''}</td>
            <td data-label="Action" class="cell-actions"><button class="btn btn-primary btn-xs" type="button" data-api-setup-review data-user-id="${user.id}">Review / mark</button></td>
          </tr>`;
        }).join('');
      }
    }
  }

  function renderSettings() {
    const settings = state.settings;
    if (!settings) return;
    const planBox = $('#planSettings');
    if (planBox) {
      planBox.innerHTML = state.plans.map((plan) => `
        <div class="admin-form-grid" style="align-items:end;border-bottom:1px solid var(--border-soft);padding-bottom:10px;margin-bottom:10px">
          <div class="field" style="margin:0"><label>${e(plan.name)} entry price (${e(settings.currency || 'USD')})</label><input class="input mono" data-plan-price="${e(plan.id)}" type="number" min="1" step="0.01" value="${Number(plan.price).toFixed(2)}"></div>
          <div class="field" style="margin:0"><label>Description</label><input class="input" data-plan-desc="${e(plan.id)}" value="${e(plan.description || '')}"></div>
        </div>`).join('');
    }
    const setValue = (id, value) => { const el = document.getElementById(id); if (el) el.value = value == null ? '' : value; };
    setValue('settingCurrency', settings.currency);
    setValue('settingSecurityPrice', Number(settings.security.price).toFixed(2));
    setValue('settingSecurityName', settings.security.name);
    setValue('settingSecurityDesc', settings.security.description);
    setValue('settingApiSetupTitle', settings.apiSetup ? settings.apiSetup.title : 'API Setup');
    setValue('settingApiSetupPrice', Number(settings.apiSetup ? settings.apiSetup.price : 200).toFixed(2));
    setValue('settingApiSetupMessage', settings.apiSetup ? settings.apiSetup.message : '');
    setValue('settingApiSetupExtra', settings.apiSetup ? settings.apiSetup.extraOptions : '');
    setValue('settingSupportEmail', settings.supportEmail || '');
    setValue('walletTrc20', settings.wallets.trc20);
    setValue('walletErc20', settings.wallets.erc20);
    setValue('walletBank', settings.wallets.bank);
    const messageMap = {
      msgBannerPending: 'bannerPending',
      msgBannerReview: 'bannerReview',
      msgBannerActive: 'bannerActive',
      msgBannerLocked: 'bannerLocked',
      msgStage2Gate: 'stage2Gate',
      msgCompletion: 'completion',
    };
    for (const [id, key] of Object.entries(messageMap)) setValue(id, settings.messages[key]);
    const list = $('#statusList');
    if (list) {
      list.innerHTML = state.statuses.map((status) => `
        <div class="row" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.07)">
          <span class="badge badge-${e(status.tone)}"><span class="dot"></span>${e(status.label)}</span>
          <span class="muted tiny">${status.stock ? 'Stock' : 'Custom'}</span>
          ${status.stock ? '' : `<button class="icon-btn" type="button" data-delete-status="${status.id}" title="Delete label">${icon('trash')}</button>`}
        </div>`).join('');
    }
  }

  async function saveBilling(event) {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    const plans = {};
    document.querySelectorAll('[data-plan-price]').forEach((input) => {
      plans[input.dataset.planPrice] = {
        price: Number(input.value),
        description: document.querySelector(`[data-plan-desc="${input.dataset.planPrice}"]`).value,
      };
    });
    window.APIPS.setLoading(button, true, 'Saving…');
    try {
      await api('/api/admin/settings', {
        method: 'PUT',
        body: {
          currency: $('#settingCurrency').value.trim(),
          plans,
          security: {
            name: $('#settingSecurityName').value.trim(),
            price: Number($('#settingSecurityPrice').value),
            description: $('#settingSecurityDesc').value.trim(),
          },
          apiSetup: {
            title: $('#settingApiSetupTitle').value.trim(),
            price: Number($('#settingApiSetupPrice').value),
            message: $('#settingApiSetupMessage').value.trim(),
            extraOptions: $('#settingApiSetupExtra').value.trim(),
          },
          supportEmail: $('#settingSupportEmail').value.trim(),
          wallets: {
            trc20: $('#walletTrc20').value.trim(),
            erc20: $('#walletErc20').value.trim(),
            bank: $('#walletBank').value.trim(),
          },
        },
      });
      await loadAll(true);
      toast('Plans and charges saved.', 'success');
    } catch (err) { toast(err.message || 'Could not save plans.', 'error'); }
    finally { window.APIPS.setLoading(button, false); }
  }

  async function saveMessages(event) {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    window.APIPS.setLoading(button, true, 'Saving…');
    try {
      await api('/api/admin/settings', {
        method: 'PUT',
        body: { messages: {
          bannerPending: $('#msgBannerPending').value,
          bannerReview: $('#msgBannerReview').value,
          bannerActive: $('#msgBannerActive').value,
          bannerLocked: $('#msgBannerLocked').value,
          stage2Gate: $('#msgStage2Gate').value,
          completion: $('#msgCompletion').value,
        } },
      });
      await loadAll(true);
      toast('Subscriber messages saved.', 'success');
    } catch (err) { toast(err.message || 'Could not save messages.', 'error'); }
    finally { window.APIPS.setLoading(button, false); }
  }

  async function createCustomStatus(event) {
    event.preventDefault();
    const label = $('#statusLabel').value.trim();
    if (!label) return toast('Enter a label.', 'error');
    const button = event.target.querySelector('button[type="submit"]');
    window.APIPS.setLoading(button, true, 'Adding…');
    try {
      await api('/api/admin/statuses', { method: 'POST', body: { label, tone: $('#statusTone').value } });
      event.target.reset();
      await loadAll(true);
      toast('Custom status label added.', 'success');
    } catch (err) { toast(err.message || 'Could not add label.', 'error'); }
    finally { window.APIPS.setLoading(button, false); }
  }

  async function deleteCustomStatus(id) {
    if (!(await window.APIPS.confirm({ title: 'Delete custom label?', message: 'Users with this label will revert to their stock status badge.', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api(`/api/admin/statuses/${id}`, { method: 'DELETE', body: {} });
      await loadAll(true);
      toast('Custom label deleted.', 'success');
    } catch (err) { toast(err.message || 'Could not delete label.', 'error'); }
  }

  function renderLogs() {
    const q = ($('#logSearch') && $('#logSearch').value.trim().toLowerCase()) || '';
    let logs = state.logs;
    if (q) {
      logs = logs.filter((log) =>
        [log.actorId, log.actorEmail, log.action, log.targetUserId, log.targetEmail, log.details].filter(Boolean).join(' ').toLowerCase().includes(q)
      );
    }
    const tbody = $('#logRows');
    if (!tbody) return;
    if (!logs.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="table-empty">${icon('scroll')}<div>No activity recorded.</div></td></tr>`;
      return;
    }
    tbody.innerHTML = logs
      .map(
        (log) => `
        <tr>
          <td data-label="Time" class="muted-cell" style="white-space:nowrap">${e(window.APIPS.fmtDateTime(log.createdAt))}<div class="cell-sub">${e(window.APIPS.timeAgo(log.createdAt))}</div></td>
          <td data-label="Action"><span class="log-action ${logTone(log.action)}"><i></i>${e(String(log.action).replace(/_/g, ' '))}</span></td>
          <td data-label="Actor"><span class="cell-key">${e(log.actorEmail || 'system')}</span>${log.actorId ? `<div class="cell-sub">Admin ID #${e(String(log.actorId))}</div>` : ''}</td>
          <td data-label="Target">${e(log.targetEmail || '—')}${log.targetUserId ? `<div class="cell-sub">Client ID #${e(String(log.targetUserId))}</div>` : ''}</td>
          <td data-label="Details" class="muted-cell">${e(log.details || '')}</td>
        </tr>`
      )
      .join('');
  }

  /* ------------------------------------------------------------ subscriber actions */

  function findUser(id) {
    return state.users.find((user) => user.id === id);
  }

  function findLicense(id) {
    return state.licenses.find((license) => license.id === id);
  }

  function openStatusModal(userId) {
    const user = findUser(userId);
    if (!user) return;
    const stock = state.statuses.filter((status) => status.stock);
    const custom = state.statuses.filter((status) => !status.stock);
    modal({
      title: `Access & label · ${user.email}`,
      subtitle: 'Stock statuses change access. Custom labels only change the displayed badge.',
      body: `
        <div class="label">Stock status</div>
        <div class="modal-actions-grid" style="margin-bottom:14px">
          ${stock.map((status) => `<button class="btn ${status.key === user.status ? 'btn-success' : 'btn-ghost'}" type="button" data-stock-status="${e(status.key)}">${e(status.label)}</button>`).join('')}
        </div>
        <div class="label">Custom label</div>
        <div class="modal-actions-grid">
          ${custom.length ? custom.map((status) => `<button class="btn btn-ghost" type="button" data-custom-status="${status.id}">${e(status.label)}</button>`).join('') : '<span class="muted tiny">No custom labels yet. Add one in Settings.</span>'}
          <button class="btn btn-ghost" type="button" data-custom-status="none">Clear custom label</button>
        </div>`,
    });
    document.querySelectorAll('[data-stock-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/users/${userId}/status`, { method: 'POST', body: { status: btn.dataset.stockStatus } });
          closeModal();
          await loadAll(true);
          toast('Access status updated.', 'success');
        } catch (err) { toast(err.message || 'Could not update status.', 'error'); }
      });
    });
    document.querySelectorAll('[data-custom-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const value = btn.dataset.customStatus;
        try {
          await api(`/api/admin/users/${userId}/custom-status`, {
            method: 'POST',
            body: { status_id: value === 'none' ? null : Number(value) },
          });
          closeModal();
          await loadAll(true);
          toast(value === 'none' ? 'Custom label cleared.' : 'Custom label assigned.', 'success');
        } catch (err) { toast(err.message || 'Could not assign label.', 'error'); }
      });
    });
  }

  function openStage2Modal(userId) {
    const user = findUser(userId);
    if (!user) return;
    const stage2 = user.stage2 || {};
    modal({
      title: `Step 2 · ${user.email}`,
      subtitle: `${user.planName || 'No plan'} · current stage: ${user.currentStage}`,
      body: `
        <div class="detail-grid">
          <div class="detail-item"><span>Stage 2 status</span><b>${e(String(stage2.status || 'WAITING').replace(/_/g, ' '))}</b></div>
          <div class="detail-item"><span>Gate</span><b>${stage2.gateOpen ? 'Open' : 'Closed'}</b></div>
          <div class="detail-item"><span>Reference</span><b class="mono">${e(stage2.ref || '—')}</b></div>
          <div class="detail-item"><span>Amount</span><b>${stage2.amount ? `${e(stage2.currency || '')} ${(Number(stage2.amount) / 100).toFixed(2)}` : '—'}</b></div>
        </div>
        ${stage2.hasReceipt ? `<a class="btn btn-ghost btn-sm full mb-0" href="/api/admin/users/${user.id}/stage2/receipt" target="_blank" rel="noopener">${icon('receipt')} View upgrade receipt</a>` : ''}
        <div class="modal-actions-grid mt-16">
          <button class="btn btn-ghost" type="button" id="stage2Gate">${stage2.gateOpen ? 'Close gate' : 'Open gate'}</button>
          <button class="btn btn-success" type="button" id="stage2Clear">${icon('check')} Approve upgrade</button>
          <button class="btn btn-danger" type="button" id="stage2Reject">${icon('x')} Reject upgrade</button>
        </div>`,
    });
    $('#stage2Gate').addEventListener('click', async () => {
      try {
        await api(`/api/admin/users/${user.id}/stage2/gate`, { method: 'POST', body: { open: !stage2.gateOpen } });
        closeModal(); await loadAll(true); toast('Stage 2 gate updated.', 'success');
      } catch (err) { toast(err.message || 'Could not update gate.', 'error'); }
    });
    $('#stage2Clear').addEventListener('click', async () => {
      if (!(await window.APIPS.confirm({ title: 'Approve security upgrade?', message: 'This releases the APK download for this subscriber.', confirmLabel: 'Approve upgrade' }))) return;
      try {
        await api(`/api/admin/users/${user.id}/stage2/clear`, { method: 'POST', body: {} });
        closeModal(); await loadAll(true); toast('Security upgrade approved. APK unlocked.', 'success');
      } catch (err) { toast(err.message || 'Could not approve upgrade.', 'error'); }
    });
    $('#stage2Reject').addEventListener('click', async () => {
      if (!(await window.APIPS.confirm({ title: 'Reject security upgrade?', message: 'The subscriber can submit a new proof.', confirmLabel: 'Reject', danger: true }))) return;
      try {
        await api(`/api/admin/users/${user.id}/stage2/reject`, { method: 'POST', body: {} });
        closeModal(); await loadAll(true); toast('Security upgrade rejected.', 'success');
      } catch (err) { toast(err.message || 'Could not reject upgrade.', 'error'); }
    });
  }

  async function changeStatus(id, status) {
    const user = findUser(id);
    if (!user) return;
    if (status === 'LOCKED_SUSPENDED') {
      const ok = await window.APIPS.confirm({
        title: 'Lock subscriber out?',
        message: `${user.email} will lose license and APK access immediately. The Android app will fail its next license check, and any live session is signed out.`,
        confirmLabel: 'Lock out',
        danger: true,
      });
      if (!ok) return;
    }
    if (status === 'PENDING_PAYMENT') {
      const ok = await window.APIPS.confirm({
        title: 'Mark as pending?',
        message: `${user.email} will be returned to Pending Payment and lose APK and license access.`,
        confirmLabel: 'Mark pending',
      });
      if (!ok) return;
    }
    try {
      const result = await api(`/api/admin/users/${id}/status`, { method: 'POST', body: { status } });
      await loadAll(true);
      if (result.autoLicense) {
        showKeys('Access unlocked · license issued', [
          { key: result.autoLicense, userEmail: user.email },
        ], 'A license was generated automatically so the subscriber can activate immediately.');
      } else {
        toast('Subscriber status updated.', 'success');
      }
    } catch (err) {
      toast(err.message || 'Could not update subscriber.', 'error');
    }
  }

  /* ------------------------------------------------------------ license actions */

  function openLicenseModal(userId) {
    const user = findUser(userId);
    if (!user) return;
    const license = user.license;
    const body = license
      ? `
        <div class="key-box">
          <span class="license-key" style="font-size:15px">${e(license.key || license.keyMasked)}</span>
          <button class="icon-btn" type="button" data-copy="${e(license.key || '')}" data-copy-message="License key copied">${icon('copy')}</button>
        </div>
        <div class="detail-grid">
          <div class="detail-item"><span>Status</span><b>${window.APIPS.licenseBadge(license.status)}</b></div>
          <div class="detail-item"><span>Duration</span><b>${e(license.durationLabel)}</b></div>
          <div class="detail-item"><span>Activated</span><b>${e(license.activatedAt ? window.APIPS.fmtDateTime(license.activatedAt) : 'Not yet')}</b></div>
          <div class="detail-item"><span>Expires</span><b>${license.durationDays === 0 ? 'Lifetime' : e(license.expiresAt ? window.APIPS.fmtDate(license.expiresAt) : 'On activation')}</b></div>
          <div class="detail-item"><span>Device</span><b class="mono">${e(license.deviceHwidMasked || 'Not bound')}</b></div>
          <div class="detail-item"><span>Account</span><b>${window.APIPS.badge(user.status)}</b></div>
        </div>
        <div class="modal-actions-grid">
          <button class="btn btn-success" type="button" id="licActivate" ${license.status === 'REVOKED' ? 'disabled' : ''}>${icon('zap')} Force activate</button>
          <button class="btn btn-ghost" type="button" id="licReset">${icon('refresh')} Reset device HWID</button>
          <button class="btn btn-danger" type="button" id="licRevoke" ${license.status === 'REVOKED' ? 'disabled' : ''}>${icon('ban')} Revoke / kill key</button>
          <button class="btn btn-ghost" type="button" id="licRegenerate">${icon('key')} Generate new key</button>
        </div>`
      : `
        <div class="notice amber" style="margin-bottom:14px">${icon('alert')}<span>This subscriber has no license yet. Generate one to unlock activation.</span></div>
        <div class="modal-actions-grid">
          <button class="btn btn-primary" type="button" id="licRegenerate">${icon('key')} Generate license</button>
        </div>`;

    modal({
      title: `License · ${user.email}`,
      subtitle: `${user.planName || 'No plan'} · ${user.email}`,
      body,
      wide: true,
    });

    const activate = $('#licActivate');
    if (activate) {
      activate.addEventListener('click', async () => {
        window.APIPS.setLoading(activate, true, 'Activating…');
        try {
          await api(`/api/admin/licenses/${license.id}/activate`, { method: 'POST', body: {} });
          closeModal();
          await loadAll(true);
          toast('License force-activated.', 'success');
        } catch (err) {
          toast(err.message || 'Could not activate license.', 'error');
          window.APIPS.setLoading(activate, false);
        }
      });
    }

    const reset = $('#licReset');
    if (reset) {
      reset.addEventListener('click', async () => {
        const ok = await window.APIPS.confirm({
          title: 'Reset device binding?',
          message: 'The bound Android HWID will be cleared. The next APK login can bind a new device.',
          confirmLabel: 'Reset HWID',
        });
        if (!ok) return;
        try {
          await api(`/api/admin/licenses/${license.id}/reset-hwid`, { method: 'POST', body: {} });
          closeModal();
          await loadAll(true);
          toast('Device HWID cleared.', 'success');
        } catch (err) {
          toast(err.message || 'Could not reset device.', 'error');
        }
      });
    }

    const revoke = $('#licRevoke');
    if (revoke) {
      revoke.addEventListener('click', async () => {
        const ok = await window.APIPS.confirm({
          title: 'Revoke this license?',
          message: 'The key will be killed immediately. The Android app will lock on its next verification.',
          confirmLabel: 'Revoke key',
          danger: true,
        });
        if (!ok) return;
        try {
          await api(`/api/admin/licenses/${license.id}/revoke`, { method: 'POST', body: {} });
          closeModal();
          await loadAll(true);
          toast('License revoked.', 'success');
        } catch (err) {
          toast(err.message || 'Could not revoke license.', 'error');
        }
      });
    }

    const regenerate = $('#licRegenerate');
    if (regenerate) {
      regenerate.addEventListener('click', async () => {
        const ok = await window.APIPS.confirm({
          title: 'Generate a new license?',
          message: 'Any existing license for this subscriber will be revoked and replaced with a fresh key.',
          confirmLabel: 'Generate new key',
          danger: true,
        });
        if (!ok) return;
        try {
          const res = await api('/api/admin/licenses/generate', {
            method: 'POST',
            body: {
              user_id: user.id,
              duration_days: (() => {
                const plan = state.plans.find((item) => item.id === user.plan);
                return plan && plan.durationDays !== undefined ? plan.durationDays : 30;
              })(),
              max_devices: 1,
              notes: 'Generated from subscriber license panel',
            },
          });
          closeModal();
          await loadAll(true);
          showKeys('New license issued', res.created, `Assigned to ${user.email}.`);
        } catch (err) {
          toast(err.message || 'Could not generate license.', 'error');
        }
      });
    }
  }

  async function licenseActionCall(id, action) {
    const license = findLicense(id);
    if (!license) return;
    if (action === 'revoke') {
      const ok = await window.APIPS.confirm({
        title: 'Revoke license?',
        message: `Key ${license.key || license.keyMasked} will be killed immediately.`,
        confirmLabel: 'Revoke',
        danger: true,
      });
      if (!ok) return;
    }
    if (action === 'reset-hwid') {
      const ok = await window.APIPS.confirm({
        title: 'Reset device binding?',
        message: 'The bound Android device will be cleared so the license can bind a new phone.',
        confirmLabel: 'Reset HWID',
      });
      if (!ok) return;
    }
    try {
      await api(`/api/admin/licenses/${id}/${action}`, { method: 'POST', body: {} });
      await loadAll(true);
      toast(
        action === 'activate' ? 'License activated.' : action === 'revoke' ? 'License revoked.' : 'Device binding cleared.',
        'success'
      );
    } catch (err) {
      toast(err.message || 'License action failed.', 'error');
    }
  }

  async function handleGenerate(event) {
    event.preventDefault();
    const userId = $('#genUser').value;
    if (!userId) return toast('Select a subscriber first.', 'error');
    const button = event.target.querySelector('button[type="submit"]');
    window.APIPS.setLoading(button, true, 'Generating…');
    try {
      const res = await api('/api/admin/licenses/generate', {
        method: 'POST',
        body: {
          user_id: Number(userId),
          duration_days: Number($('#genDuration').value),
          max_devices: Number($('#genDevices').value),
          notes: $('#genNotes').value.trim(),
        },
      });
      event.target.reset();
      $('#genDuration').value = '90';
      await loadAll(true);
      showKeys('License generated & assigned', res.created, 'Give the key to your subscriber. It is also visible in their portal.');
    } catch (err) {
      toast(err.message || 'Could not generate license.', 'error');
    } finally {
      window.APIPS.setLoading(button, false);
    }
  }

  async function handleBulkGenerate(event) {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    const count = Number($('#bulkCount').value);
    window.APIPS.setLoading(button, true, 'Generating…');
    try {
      const res = await api('/api/admin/licenses/generate', {
        method: 'POST',
        body: {
          duration_days: Number($('#bulkDuration').value),
          max_devices: 1,
          count,
        },
      });
      await loadAll(true);
      const target = $('#generatedKeys');
      target.innerHTML = res.created
        .map(
          (item) => `<div class="generated-key"><span>${e(item.key)}</span><button class="icon-btn" type="button" data-copy="${e(item.key)}" data-copy-message="Key copied">${icon('copy')}</button></div>`
        )
        .join('');
      showKeys('Standalone keys generated', res.created, 'These keys are unassigned. Assign them from the vault when needed.');
    } catch (err) {
      toast(err.message || 'Could not generate keys.', 'error');
    } finally {
      window.APIPS.setLoading(button, false);
    }
  }

  function showKeys(title, keys, subtitle) {
    const body = `
      ${subtitle ? `<p class="muted tiny" style="margin-bottom:13px">${e(subtitle)}</p>` : ''}
      <div class="generated-keys">
        ${keys
          .map(
            (item) => `
          <div class="generated-key">
            <span>${e(item.key)}</span>
            ${item.userEmail ? `<span class="muted tiny">${e(item.userEmail)}</span>` : ''}
            <button class="icon-btn" type="button" data-copy="${e(item.key)}" data-copy-message="Key copied">${icon('copy')}</button>
          </div>`
          )
          .join('')}
      </div>
      <div class="notice blue mt-16">${icon('shield')}<span>Store these keys securely. They remain retrievable from the license vault by administrators.</span></div>`;
    modal({
      title,
      subtitle: `${keys.length} key${keys.length === 1 ? '' : 's'}`,
      body,
      footer: `<button class="btn btn-primary" type="button" data-close>Done</button>`,
    });
  }

  function openAssignModal(licenseId) {
    const license = findLicense(licenseId);
    if (!license) return;
    const body = `
      <p class="muted tiny" style="margin-bottom:12px">Assigning key <span class="mono">${e(license.key || license.keyMasked)}</span> (${e(license.durationLabel)}).</p>
      <div class="field">
        <label for="assignUser">Subscriber</label>
        <select class="select" id="assignUser">
          <option value="">Select a subscriber…</option>
          ${state.users
            .map((user) => `<option value="${user.id}">${e(user.email)} — ${e(user.planName || 'No plan')}</option>`)
            .join('')}
        </select>
      </div>
      <button class="btn btn-primary full" type="button" id="assignSubmit">Assign license</button>`;
    modal({ title: 'Assign standalone license', body });
    $('#assignSubmit').addEventListener('click', async (event) => {
      const userId = $('#assignUser').value;
      if (!userId) return toast('Select a subscriber.', 'error');
      const button = event.currentTarget;
      window.APIPS.setLoading(button, true, 'Assigning…');
      try {
        await api(`/api/admin/licenses/${licenseId}/assign`, {
          method: 'POST',
          body: { user_id: Number(userId) },
        });
        closeModal();
        await loadAll(true);
        toast('License assigned.', 'success');
      } catch (err) {
        toast(err.message || 'Could not assign license.', 'error');
        window.APIPS.setLoading(button, false);
      }
    });
  }

  /* ------------------------------------------------------------ plans & API setup admin */

  function renderPlans() {
    const host = $('#planManagerList');
    if (!host) return;
    const summary = $('#planManagerSummary');
    if (summary) summary.textContent = `${state.plans.length} plan${state.plans.length === 1 ? '' : 's'} available. Edit details below or assign a plan per subscriber from Subscribers → Plan.`;
    if (!state.plans.length) {
      host.innerHTML = `<div class="muted tiny">No plans configured.</div>`;
      return;
    }
    host.innerHTML = state.plans.map((plan) => `
      <form class="section-card" data-plan-edit-form data-plan-id="${e(plan.id)}" style="padding:14px">
        <div class="row" style="justify-content:space-between;margin-bottom:10px">
          <b>${e(plan.name)}</b>
          <span class="badge badge-${plan.custom ? 'blue' : 'slate'}"><span class="dot"></span>${plan.custom ? 'Custom' : 'Built-in'}</span>
        </div>
        <div class="admin-form-grid">
          <div class="field" style="margin:0"><label>Name</label><input class="input" data-edit-plan-name maxlength="60" value="${e(plan.name)}" required></div>
          <div class="field" style="margin:0"><label>Price (${e(state.settings ? state.settings.currency : 'USD')})</label><input class="input mono" data-edit-plan-price type="number" min="1" step="0.01" value="${Number(plan.price).toFixed(2)}" required></div>
          <div class="field" style="margin:0"><label>Duration (days, 0 = lifetime)</label><input class="input mono" data-edit-plan-duration type="number" min="0" step="1" value="${Number(plan.durationDays)}" required></div>
          <div class="field" style="margin:0"><label>Description</label><input class="input" data-edit-plan-desc maxlength="300" value="${e(plan.description || '')}"></div>
        </div>
        <button class="btn btn-primary btn-sm mt-12" type="submit" data-save-plan="${e(plan.id)}">${icon('check')} Save plan</button>
      </form>`).join('');
  }

  async function handleCreatePlan(event) {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    const payload = {
      name: $('#newPlanName').value.trim(),
      price: Number($('#newPlanPrice').value),
      durationDays: Number($('#newPlanDuration').value),
      description: $('#newPlanDescription').value.trim(),
    };
    if (payload.name.length < 2) return toast('Enter a plan name.', 'error');
    if (!Number.isFinite(payload.price) || payload.price < 1) return toast('Enter a valid price.', 'error');
    if (!Number.isInteger(payload.durationDays) || payload.durationDays < 0) return toast('Duration must be 0 or more whole days.', 'error');
    window.APIPS.setLoading(button, true, 'Creating…');
    try {
      await api('/api/admin/plans', { method: 'POST', body: payload });
      event.target.reset();
      $('#newPlanDuration').value = '90';
      await loadAll(true);
      toast('Custom plan created.', 'success');
    } catch (err) {
      toast(err.message || 'Could not create plan.', 'error');
    } finally {
      window.APIPS.setLoading(button, false);
    }
  }

  async function handleShellSubmit(event) {
    const form = event.target.closest('[data-plan-edit-form]');
    if (!form) return;
    event.preventDefault();
    const id = form.dataset.planId;
    const button = form.querySelector('[data-save-plan]');
    const payload = {
      name: form.querySelector('[data-edit-plan-name]').value.trim(),
      price: Number(form.querySelector('[data-edit-plan-price]').value),
      durationDays: Number(form.querySelector('[data-edit-plan-duration]').value),
      description: form.querySelector('[data-edit-plan-desc]').value.trim(),
    };
    if (payload.name.length < 2) return toast('Enter a plan name.', 'error');
    if (!Number.isFinite(payload.price) || payload.price < 1) return toast('Enter a valid price.', 'error');
    if (!Number.isInteger(payload.durationDays) || payload.durationDays < 0) return toast('Duration must be 0 or more whole days.', 'error');
    window.APIPS.setLoading(button, true, 'Saving…');
    try {
      await api(`/api/admin/plans/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
      await loadAll(true);
      toast('Plan updated.', 'success');
    } catch (err) {
      toast(err.message || 'Could not update plan.', 'error');
      window.APIPS.setLoading(button, false);
    }
  }

  function openPlanModal(userId) {
    const user = findUser(userId);
    if (!user) return;
    const body = `
      <p class="muted tiny" style="margin-bottom:12px">Current plan: <b>${e(user.planName || 'Not selected')}</b>. Changes persist and appear in the subscriber portal after refresh.</p>
      <div class="field">
        <label for="planAssignSelect">Assign plan</label>
        <select class="select" id="planAssignSelect">
          ${state.plans.map((plan) => `<option value="${e(plan.id)}" ${plan.id === user.plan ? 'selected' : ''}>${e(plan.name)} — $${Number(plan.price).toFixed(2)} · ${plan.durationDays === 0 ? 'Lifetime' : `${plan.durationDays} days`}</option>`).join('')}
        </select>
        <p class="form-help">An unactivated license adopts the new duration. An active license's expiry is recalculated from its activation date.</p>
      </div>
      <button class="btn btn-primary full" type="button" id="planAssignSave">${icon('check')} Save plan assignment</button>`;
    modal({ title: `Assign plan · ${user.email}`, body });
    $('#planAssignSave').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const planId = $('#planAssignSelect').value;
      if (!planId) return toast('Select a plan.', 'error');
      window.APIPS.setLoading(button, true, 'Saving…');
      try {
        const result = await api(`/api/admin/users/${user.id}/plan`, {
          method: 'POST',
          body: { plan: planId },
        });
        closeModal();
        await loadAll(true);
        toast(`Plan assigned: ${result.plan.name}${result.licenseUpdated ? ' (license duration updated)' : ''}.`, 'success');
      } catch (err) {
        toast(err.message || 'Could not assign plan.', 'error');
        window.APIPS.setLoading(button, false);
      }
    });
  }

  function openApiSetupModal(userId) {
    const user = findUser(userId);
    if (!user) return;
    const setup = user.apiSetup || {};
    const amount = setup.amount != null
      ? `${(Number(setup.amount) / 100).toFixed(2)} USDT`
      : `${Number(state.settings && state.settings.apiSetup ? state.settings.apiSetup.price : 200).toFixed(2)} USDT`;
    const statusLabel = setup.statusLabel || String(setup.status || 'Not submitted').replace(/_/g, ' ');
    modal({
      title: `API setup fee · ${user.email}`,
      subtitle: 'Review the proof and mark the fee Paid, Pending or Rejected.',
      body: `
        <div class="detail-grid">
          <div class="detail-item"><span>Status</span><b>${e(statusLabel)}</b></div>
          <div class="detail-item"><span>Amount</span><b>${amount}</b></div>
          <div class="detail-item"><span>Method</span><b>${e(setup.method || '—')}</b></div>
          <div class="detail-item"><span>Reference</span><b class="mono">${e(setup.ref || '—')}</b></div>
          <div class="detail-item"><span>Submitted</span><b>${e(setup.submittedAt ? window.APIPS.fmtDateTime(setup.submittedAt) : '—')}</b></div>
          <div class="detail-item"><span>Reviewed</span><b>${e(setup.reviewedAt ? window.APIPS.fmtDateTime(setup.reviewedAt) : '—')}</b></div>
        </div>
        ${setup.hasProof ? `<a class="btn btn-ghost btn-sm full mb-0" href="/api/admin/users/${user.id}/api-setup/proof" target="_blank" rel="noopener">${icon('receipt')} View payment proof (${e(setup.proofName || 'file')})</a>` : `<div class="notice amber" style="margin-bottom:12px">${icon('alert')}<span>No proof file has been submitted yet.</span></div>`}
        ${setup.note ? `<div class="notice blue mt-16">${icon('scroll')}<span>Previous note: ${e(setup.note)}</span></div>` : ''}
        <div class="field mt-16">
          <label for="apiSetupReviewNote">Review note (optional)</label>
          <textarea class="textarea" id="apiSetupReviewNote" maxlength="500" placeholder="e.g. Verified TRC20 transfer"></textarea>
        </div>
        <div class="modal-actions-grid">
          <button class="btn btn-success" type="button" id="apiSetupPaid">${icon('check')} Mark Paid</button>
          <button class="btn btn-ghost" type="button" id="apiSetupPending">${icon('clock')} Mark Pending</button>
          <button class="btn btn-danger" type="button" id="apiSetupRejected">${icon('x')} Mark Rejected</button>
        </div>`,
      wide: true,
    });
    const bind = (id, status, label) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.addEventListener('click', async () => {
        const note = $('#apiSetupReviewNote').value.trim();
        window.APIPS.setLoading(btn, true, 'Saving…');
        try {
          await api(`/api/admin/users/${user.id}/api-setup/status`, {
            method: 'POST',
            body: { status, note },
          });
          closeModal();
          await loadAll(true);
          toast(`API setup marked ${label}.`, 'success');
        } catch (err) {
          toast(err.message || 'Could not update API setup status.', 'error');
          window.APIPS.setLoading(btn, false);
        }
      });
    };
    bind('apiSetupPaid', 'PAID', 'Paid');
    bind('apiSetupPending', 'PENDING_REVIEW', 'Pending');
    bind('apiSetupRejected', 'REJECTED', 'Rejected');
  }

  /* ------------------------------------------------------------ APK */

  async function handleApkUpload(event) {
    event.preventDefault();
    const file = $('#apkFile').files[0];
    if (!file) return toast('Select an .apk file.', 'error');
    const version = $('#apkVersion').value.trim();
    if (!version) return toast('Enter a version tag.', 'error');
    const button = event.target.querySelector('button[type="submit"]');
    const data = new FormData();
    data.append('apk', file);
    data.append('version', version);
    data.append('release_notes', $('#apkNotes').value.trim());
    data.append('activate', $('#apkActivate').checked ? 'true' : 'false');

    window.APIPS.setLoading(button, true, 'Uploading build…');
    try {
      const result = await api('/api/admin/apk', { method: 'POST', body: data });
      toast(`${result.apk.version} uploaded${result.isActive ? ' and published' : ''}.`, 'success');
      event.target.reset();
      $('#apkVersion').value = 'v2.5.1';
      $('#apkActivate').checked = true;
      $('#apkFileName').textContent = 'Choose an .apk file';
      $('#apkDrop').classList.remove('has-file');
      await loadAll(true);
    } catch (err) {
      toast(err.message || 'APK upload failed.', 'error');
    } finally {
      window.APIPS.setLoading(button, false);
    }
  }

  async function publishApk(id) {
    const version = state.versions.find((v) => v.id === id);
    const ok = await window.APIPS.confirm({
      title: 'Publish this build?',
      message: `${version ? version.version : 'This build'} will become the active APK served to every verified subscriber.`,
      confirmLabel: 'Publish build',
    });
    if (!ok) return;
    try {
      await api(`/api/admin/apk/${id}`, { method: 'PATCH', body: { is_active: true } });
      await loadAll(true);
      toast('Build published.', 'success');
    } catch (err) {
      toast(err.message || 'Could not publish build.', 'error');
    }
  }

  function openApkEditModal(id) {
    const version = state.versions.find((v) => v.id === id);
    if (!version) return;
    modal({
      title: `Edit ${version.version}`,
      subtitle: 'Update the version tag or release notes without re-uploading the binary.',
      body: `
        <div class="field">
          <label for="editVersion">Version tag</label>
          <input class="input mono" id="editVersion" value="${e(version.version)}" maxlength="40">
        </div>
        <div class="field">
          <label for="editNotes">Release notes</label>
          <textarea class="textarea" id="editNotes" maxlength="2000" style="min-height:110px">${e(version.releaseNotes || '')}</textarea>
        </div>
        <label class="checkbox mb-0">
          <input type="checkbox" id="editActive" ${version.isActive ? 'checked' : ''}>
          <span>Serve this build as the active APK</span>
        </label>`,
      footer: `
        <button class="btn btn-ghost" type="button" data-close>Cancel</button>
        <button class="btn btn-primary" type="button" id="editApkSave">Save changes</button>`,
    });
    $('#editApkSave').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      window.APIPS.setLoading(button, true, 'Saving…');
      try {
        await api(`/api/admin/apk/${id}`, {
          method: 'PATCH',
          body: {
            version: $('#editVersion').value.trim(),
            release_notes: $('#editNotes').value.trim(),
            is_active: $('#editActive').checked,
          },
        });
        closeModal();
        await loadAll(true);
        toast('Build details updated.', 'success');
      } catch (err) {
        toast(err.message || 'Could not update build.', 'error');
        window.APIPS.setLoading(button, false);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
