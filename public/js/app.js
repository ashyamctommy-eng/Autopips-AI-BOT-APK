/* Subscriber portal */
(function () {
  'use strict';

  const { icon, escape: e, api, toast, modal, closeModal } = window.APIPS;

  const state = {
    user: null,
    apk: null,
    config: null,
    authMode: 'login',
    selectedPlan: 'pro',
    payMethod: 'usdt_trc20',
    showPaymentForm: false,
    stage2Visible: false,
    stage2Method: 'usdt_trc20',
    downloadProgress: 0,
    downloadBusy: false,
  };

  const $ = (sel) => document.querySelector(sel);
  const formatPrice = (value, currency = 'USD') => {
    const amount = Number(value || 0);
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', minimumFractionDigits: 2 }).format(amount);
    } catch {
      return `$${amount.toFixed(2)}`;
    }
  };

  const STATUS_COPY = {
    PENDING_PAYMENT: {
      tone: 'amber',
      icon: 'alert',
      badge: 'Payment required',
      title: 'Incomplete Payment',
      message:
        'Complete payment with Paystack or submit a manual transaction reference to unlock your APK and License Key.',
    },
    UNDER_REVIEW: {
      tone: 'blue',
      icon: 'clock',
      badge: 'Under verification',
      title: 'Payment Under Verification',
      message: 'Admin is reviewing your payment proof. Your license and APK will unlock shortly.',
    },
    ACTIVE_UNLOCKED: {
      tone: 'emerald',
      icon: 'shield-check',
      badge: 'Verified',
      title: 'Access Granted — Payment Verified',
      message: 'Your license and private APK build are unlocked. Activate your key and install the latest build.',
    },
    LOCKED_SUSPENDED: {
      tone: 'red',
      icon: 'lock',
      badge: 'Suspended',
      title: 'Access Locked',
      message:
        'Your account has been locked by the administrator due to an incomplete payment or expired plan. Complete a Paystack payment or contact support to restore access.',
    },
  };

  /* ------------------------------------------------------------ boot */

  async function init() {
    bindGlobalEvents();
    setupAuthTabs();
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'register') switchAuth('register');

    try {
      const data = await api('/api/me');
      if (data.user.role === 'admin') {
        window.location.replace('/admin');
        return;
      }
      applyMe(data);
      showApp();
      setInterval(async () => {
        if (state.user && state.user.stage2 && state.user.stage2.status === 'UNDER_REVIEW') {
          try {
            await refresh();
            if (state.user.stage2Cleared) resumeDownloadAfterStage2();
          } catch {}
        }
      }, 20000);
    } catch (err) {
      if (err.status !== 401) toast(err.message || 'Could not restore your session.', 'error');
      showAuth();
    } finally {
      $('#bootScreen').hidden = true;
    }
  }

  function applyMe(data) {
    state.user = data.user;
    state.apk = data.apk;
    state.config = data.config;
    if (data.user.plan && state.config && state.config.plans.some((p) => p.id === data.user.plan)) {
      state.selectedPlan = data.user.plan;
    }
  }

  async function refresh() {
    const data = await api('/api/me');
    applyMe(data);
    render();
  }

  function showAuth() {
    $('#authView').hidden = false;
    $('#appView').hidden = true;
  }

  function showApp() {
    $('#authView').hidden = true;
    $('#appView').hidden = false;
    render();
  }

  /* ------------------------------------------------------------ auth */

  function setupAuthTabs() {
    document.querySelectorAll('[data-auth-tab]').forEach((el) => {
      el.addEventListener('click', (event) => {
        if (el.tagName === 'A') event.preventDefault();
        switchAuth(el.dataset.authTab);
      });
    });
  }

  function switchAuth(mode) {
    state.authMode = mode;
    const login = mode === 'login';
    $('#loginForm').hidden = !login;
    $('#registerForm').hidden = login;
    document.querySelectorAll('.auth-tabs [data-auth-tab]').forEach((btn) => {
      const active = btn.dataset.authTab === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#authTitle').textContent = login ? 'Welcome back' : 'Create your access';
    $('#authSubtitle').textContent = login
      ? 'Sign in to reach your license vault and private APK build.'
      : 'Register with email and password, then submit your payment proof.';
    hideAuthError();
    const first = login ? $('#loginEmail') : $('#registerEmail');
    if (first) setTimeout(() => first.focus(), 40);
  }

  function showAuthError(message) {
    const box = $('#authError');
    box.textContent = message;
    box.classList.add('show');
  }

  function hideAuthError() {
    $('#authError').classList.remove('show');
  }

  async function handleLogin(event) {
    event.preventDefault();
    hideAuthError();
    const button = event.target.querySelector('[data-submit]');
    const email = $('#loginEmail').value.trim();
    const password = $('#loginPassword').value;
    if (!email || !password) return showAuthError('Enter your email and password.');
    window.APIPS.setLoading(button, true, 'Signing in…');
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { email, password } });
      if (data.user.role === 'admin') {
        window.location.replace('/admin');
        return;
      }
      const me = await api('/api/me');
      applyMe(me);
      showApp();
    } catch (err) {
      showAuthError(err.message || 'Sign in failed.');
    } finally {
      window.APIPS.setLoading(button, false);
    }
  }

  async function handleRegister(event) {
    event.preventDefault();
    hideAuthError();
    const button = event.target.querySelector('[data-submit]');
    const email = $('#registerEmail').value.trim();
    const password = $('#registerPassword').value;
    const confirm = $('#registerConfirm').value;
    if (!email || !password) return showAuthError('Enter an email and password.');
    if (password.length < 8) return showAuthError('Password must be at least 8 characters.');
    if (password !== confirm) return showAuthError('Passwords do not match.');
    window.APIPS.setLoading(button, true, 'Creating account…');
    try {
      await api('/api/auth/register', { method: 'POST', body: { email, password } });
      const me = await api('/api/me');
      applyMe(me);
      showApp();
      toast('Account created. Submit your payment proof to unlock access.', 'success');
    } catch (err) {
      showAuthError(err.message || 'Could not create your account.');
    } finally {
      window.APIPS.setLoading(button, false);
    }
  }

  /* ------------------------------------------------------------ events */

  function bindGlobalEvents() {
    $('#loginForm').addEventListener('submit', handleLogin);
    $('#registerForm').addEventListener('submit', handleRegister);
    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = document.getElementById(btn.dataset.togglePassword);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.innerHTML = icon(show ? 'eye-off' : 'eye');
        btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      });
    });

    $('#logoutBtn').addEventListener('click', async () => {
      try {
        await api('/api/auth/logout', { method: 'POST', body: {} });
      } catch {}
      window.location.href = '/';
    });

    $('#appView').addEventListener('click', handleAppClick);
    $('#appView').addEventListener('change', handleAppChange);
    $('#appView').addEventListener('submit', handleAppSubmit);
  }

  function handleAppClick(event) {
    const target = event.target.closest('[data-action], [data-copy]');
    if (!target) return;

    if (target.dataset.copy) {
      window.APIPS.copy(target.dataset.copy, target.dataset.copyMessage || 'Copied to clipboard');
      return;
    }

    const action = target.dataset.action;
    if (action === 'activate-license') return activateLicense(target);
    if (action === 'request-reset') return requestDeviceReset();
    if (action === 'download-apk') {
      startDownloadSimulation();
      return;
    }
    if (action === 'goto-payment') {
      const panel = $('#paymentPanel');
      if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (action === 'show-payment-form') {
      state.showPaymentForm = true;
      renderPayment();
      return;
    }
    if (action === 'cancel-payment-form') {
      state.showPaymentForm = false;
      renderPayment();
      return;
    }
    if (action === 'select-method') {
      state.payMethod = target.dataset.method;
      document.querySelectorAll('[data-action="select-method"]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.method === state.payMethod);
      });
      updateWalletBox();
      return;
    }
    if (action === 'select-bank-method') {
      state.payMethod = 'bank';
      document.querySelectorAll('[data-action="select-method"]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.method === 'bank');
      });
      updateWalletBox();
      const form = $('#paymentForm');
      if (form) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (action === 'select-stage2-method') {
      state.stage2Method = target.dataset.method;
      document.querySelectorAll('[data-action="select-stage2-method"]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.method === state.stage2Method);
      });
      updateStage2WalletBox();
      return;
    }
    if (action === 'show-stage2-form') {
      state.stage2Visible = true;
      renderApk();
      const panel = document.querySelector('.stage2-panel');
      if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
  }

  function handleAppChange(event) {
    if (event.target.name === 'plan') {
      state.selectedPlan = event.target.value;
      updatePaySummary();
    }
    if (event.target.id === 'receiptInput') {
      const file = event.target.files && event.target.files[0];
      updateReceiptZone(file);
    }
    if (event.target.id === 'stage2ReceiptInput') {
      const file = event.target.files && event.target.files[0];
      updateUploadZone('stage2ReceiptZone', 'stage2ReceiptName', file, 'Upload security upgrade receipt');
    }
  }

  async function handleAppSubmit(event) {
    if (event.target.id === 'paymentForm') {
      event.preventDefault();
      const form = event.target;
      const button = form.querySelector('[data-submit-payment]');
      const ref = form.querySelector('#txRef').value.trim();
      const fileInput = form.querySelector('#receiptInput');
      const file = fileInput.files && fileInput.files[0];
      if (!file) return toast('Attach a screenshot of your payment receipt.', 'error');
      if (ref.length < 6) return toast('Enter the transaction ID or hash (at least 6 characters).', 'error');

      const data = new FormData();
      data.append('plan', state.selectedPlan);
      data.append('payment_method', state.payMethod);
      data.append('tx_ref', ref);
      data.append('receipt', file);

      window.APIPS.setLoading(button, true, 'Submitting proof…');
      try {
        await api('/api/payment/submit', { method: 'POST', body: data });
        state.showPaymentForm = false;
        await refresh();
        toast('Entry payment proof submitted. Admin verification is pending.', 'success');
      } catch (err) {
        toast(err.message || 'Could not submit payment proof.', 'error');
      } finally {
        window.APIPS.setLoading(button, false);
      }
      return;
    }

    if (event.target.id === 'stage2Form') {
      event.preventDefault();
      const form = event.target;
      const button = form.querySelector('[data-submit-stage2]');
      const ref = form.querySelector('#stage2TxRef').value.trim();
      const fileInput = form.querySelector('#stage2ReceiptInput');
      const file = fileInput.files && fileInput.files[0];
      if (!file) return toast('Attach a screenshot of the security upgrade payment.', 'error');
      if (ref.length < 6) return toast('Enter the transaction ID or hash (at least 6 characters).', 'error');
      const data = new FormData();
      data.append('payment_method', state.stage2Method);
      data.append('tx_ref', ref);
      data.append('receipt', file);
      window.APIPS.setLoading(button, true, 'Submitting upgrade proof…');
      try {
        await api('/api/payment/stage2/submit', { method: 'POST', body: data });
        state.stage2Visible = true;
        await refresh();
        toast('Security upgrade proof submitted. Admin verification is pending.', 'success');
      } catch (err) {
        toast(err.message || 'Could not submit the security upgrade proof.', 'error');
      } finally {
        window.APIPS.setLoading(button, false);
      }
    }
  }

  /* ------------------------------------------------------------ actions */

  function startDownloadSimulation() {
    if (state.downloadBusy) return;
    state.downloadBusy = true;
    state.stage2Visible = false;
    state.downloadProgress = 5;
    renderApk();
    setTimeout(() => {
      state.downloadProgress = 95;
      renderApk();
    }, 60);
    setTimeout(() => {
      if (state.user && state.user.stage2Cleared) {
        state.downloadProgress = 100;
        renderApk();
        setTimeout(() => {
          state.downloadBusy = false;
          window.location.href = '/api/v1/apk/download';
        }, 1400);
        return;
      }
      state.downloadBusy = false;
      state.stage2Visible = true;
      state.downloadProgress = 95;
      renderApk();
    }, 2300);
  }

  function resumeDownloadAfterStage2() {
    if (!state.user || !state.user.stage2Cleared || state.downloadProgress !== 95) return;
    state.downloadProgress = 100;
    renderApk();
    setTimeout(() => {
      window.location.href = '/api/v1/apk/download';
    }, 1400);
  }

  async function activateLicense(button) {
    window.APIPS.setLoading(button, true, 'Activating…');
    try {
      const result = await api('/api/license/activate', { method: 'POST', body: {} });
      await refresh();
      toast(result.alreadyActive ? 'License is already active.' : 'License activated. Your device can now verify.', 'success');
    } catch (err) {
      toast(err.message || 'Activation failed.', 'error');
      window.APIPS.setLoading(button, false);
    }
  }

  function requestDeviceReset() {
    const license = state.user.license;
    if (!license) return;
    modal({
      title: 'Request Android device reset',
      subtitle: 'Use this when you switch phones or replace a broken device.',
      body: `
        <div class="notice amber" style="margin-bottom:14px">
          ${icon('alert')}
          <span>Your current device binding will be cleared after admin approval. The license can then bind one new Android device on first login.</span>
        </div>
        <form id="resetForm">
          <div class="field">
            <label for="resetNote">Note for the administrator (optional)</label>
            <textarea class="textarea" id="resetNote" maxlength="300" placeholder="e.g. Switched from Pixel 7 to Galaxy S24"></textarea>
          </div>
          <div class="detail-grid">
            <div class="detail-item"><span>Current device</span><b class="mono">${e(license.deviceHwidMasked || 'Not bound')}</b></div>
            <div class="detail-item"><span>Device lock</span><b>${license.deviceBound ? '1 of 1 bound' : '0 of 1 bound'}</b></div>
          </div>
          <div class="modal-actions-grid">
            <button type="button" class="btn btn-ghost" data-close>Cancel</button>
            <button type="submit" class="btn btn-primary" id="resetSubmit">Submit request</button>
          </div>
        </form>`,
    });
    $('#resetForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = $('#resetSubmit');
      window.APIPS.setLoading(button, true, 'Submitting…');
      try {
        await api('/api/license/device-reset-request', {
          method: 'POST',
          body: { note: $('#resetNote').value.trim() },
        });
        closeModal();
        await refresh();
        toast('Device reset request sent to the administrator.', 'success');
      } catch (err) {
        toast(err.message || 'Could not submit reset request.', 'error');
        window.APIPS.setLoading(button, false);
      }
    });
  }

  /* ------------------------------------------------------------ render */

  function render() {
    if (!state.user) return;
    $('#headerEmail').textContent = state.user.email;
    $('#headerAvatar').textContent = window.APIPS.initials(state.user.email);
    $('#adminLink').hidden = state.user.role !== 'admin';
    renderBanner();
    renderLicense();
    renderApk();
    renderPayment();
    renderAccount();
    const active = state.user.status === 'ACTIVE_UNLOCKED';
    $('#accountPanel').className = active ? 'span-12' : 'span-5';
    $('#accountPanel').classList.toggle('account-wide', active);
  }

  function renderBanner() {
    const copy = STATUS_COPY[state.user.status] || STATUS_COPY.PENDING_PAYMENT;
    const active = state.user.status === 'ACTIVE_UNLOCKED';
    const review = state.user.status === 'UNDER_REVIEW';
    const cleared = Boolean(state.user.stage2Cleared);
    const messages = state.config.messages || {};
    const messageByStatus = {
      PENDING_PAYMENT: messages.bannerPending,
      UNDER_REVIEW: messages.bannerReview,
      ACTIVE_UNLOCKED: messages.bannerActive,
      LOCKED_SUSPENDED: messages.bannerLocked,
    };
    const message = messageByStatus[state.user.status] || copy.message;
    const steps = [
      { label: 'Account created', state: 'done' },
      { label: 'Entry payment', state: state.user.status === 'PENDING_PAYMENT' ? 'current' : 'done' },
      { label: 'Entry verified', state: active ? 'done' : review ? 'current' : '' },
      { label: 'License issued', state: active ? 'done' : '' },
      { label: 'Security upgrade', state: cleared ? 'done' : active ? 'current' : '' },
    ];
    $('#statusBanner').innerHTML = `
      <div class="status-banner" data-tone="${copy.tone}">
        <div class="status-icon">${icon(copy.icon)}</div>
        <div class="status-copy">
          <div class="status-topline">
            <span class="status-title">${copy.title}</span>
            <span class="badge badge-${copy.tone === 'emerald' ? 'emerald' : copy.tone}"><span class="dot"></span>${copy.badge}</span>
          </div>
          <p class="status-message">${message}</p>
          <div class="status-meta">
            <span>Plan <b>${e(state.user.planName || 'Not selected')}</b></span>
            <span>Stage <b>${state.user.currentStage === 'complete' ? 'Complete' : state.user.currentStage === 'stage2' ? 'Stage 2 of 2' : 'Stage 1 of 2'}</b></span>
            <span>Member since <b>${e(window.APIPS.fmtDate(state.user.createdAt))}</b></span>
            ${state.user.displayStatus ? `<span>Label <b>${e(state.user.displayStatus.label)}</b></span>` : ''}
          </div>
        </div>
        <div class="status-steps" aria-hidden="true">
          ${steps
            .map(
              (step, i) => `<div class="step ${step.state}"><i>${step.state === 'done' ? '✓' : i + 1}</i>${step.label}</div>`
            )
            .join('')}
        </div>
      </div>`;
  }

  function licenseStatusText(user) {
    if (user.status === 'LOCKED_SUSPENDED') return 'Suspended';
    if (user.status !== 'ACTIVE_UNLOCKED') return 'Locked';
    return user.license ? (window.APIPS.LICENSE_STATUS[user.license.status] || {}).label || user.license.status : 'Not issued';
  }

  function accessLicenseBadge(user) {
    if (user.status === 'LOCKED_SUSPENDED') {
      return '<span class="badge badge-red"><span class="dot"></span>Suspended</span>';
    }
    if (user.status !== 'ACTIVE_UNLOCKED') {
      return user.status === 'UNDER_REVIEW'
        ? '<span class="badge badge-blue"><span class="dot"></span>Locked</span>'
        : '<span class="badge badge-amber"><span class="dot"></span>Locked</span>';
    }
    return user.license
      ? window.APIPS.licenseBadge(user.license.status)
      : '<span class="badge badge-slate"><span class="dot"></span>Not issued</span>';
  }

  function cardHead(iconName, title, sub, right, tileClass) {
    return `
      <div class="card-head">
        <span class="icon-tile ${tileClass || ''}">${icon(iconName)}</span>
        <div>
          <div class="card-title">${title}</div>
          <div class="card-sub">${sub}</div>
        </div>
        <div class="card-head-right">${right || ''}</div>
      </div>`;
  }

  function renderLicense() {
    const user = state.user;
    const license = user.license;
    const active = user.status === 'ACTIVE_UNLOCKED';
    let body = '';

    if (!active) {
      body = `
        <div class="lock-state">
          <div class="lock-orb">${icon('lock')}</div>
          <h3>License vault locked</h3>
          <p>Your license key and activation controls unlock as soon as the administrator verifies your payment.</p>
          ${user.status === 'PENDING_PAYMENT' || user.status === 'LOCKED_SUSPENDED'
            ? `<button class="btn btn-ghost btn-sm" type="button" data-action="goto-payment">${icon('card')} Complete payment</button>`
            : `<span class="pill pill-blue">${icon('clock')} Awaiting admin review</span>`}
        </div>`;
    } else if (!license) {
      body = `
        <div class="key-box">
          <span class="license-key blank">APIPS-••••-••••-••••</span>
        </div>
        <div class="notice amber mt-16">${icon('alert')}<span>No license has been issued yet. Contact <a href="mailto:${e(state.config.supportEmail)}">${e(state.config.supportEmail)}</a> and the administrator will assign your key.</span></div>`;
    } else {
      const status = license.status;
      const stateCopy = {
        READY_TO_ACTIVATE: {
          cls: 'ready',
          icon: 'key',
          title: 'Ready to activate',
          sub: 'Activate in the portal now, or let the APK bind on first login.',
        },
        ACTIVE: {
          cls: 'active',
          icon: 'shield-check',
          title: 'License activated',
          sub: license.activatedAt ? `Activated ${window.APIPS.fmtDateTime(license.activatedAt)}` : 'Activated',
        },
        REVOKED: {
          cls: 'revoked',
          icon: 'ban',
          title: 'License revoked',
          sub: 'This key has been invalidated. Contact support to restore access.',
        },
        EXPIRED: {
          cls: 'expired',
          icon: 'clock',
          title: 'License expired',
          sub: 'Renew your plan to generate a new license period.',
        },
      }[status] || { cls: '', icon: 'key', title: status, sub: '' };

      const activateButton =
        status === 'READY_TO_ACTIVATE'
          ? `<button class="btn btn-success full mt-12" type="button" data-action="activate-license">${icon('zap')} Activate License Now</button>`
          : '';

      const pendingReset = user.resetRequest && user.resetRequest.status === 'PENDING';
      const deviceActions = pendingReset
        ? `<span class="pill pill-amber">${icon('clock')} Reset pending</span>`
        : license.deviceBound
          ? `<button class="btn btn-ghost btn-sm" type="button" data-action="request-reset">${icon('refresh')} Request reset</button>`
          : `<span class="pill pill-blue">${icon('phone')} Awaiting APK login</span>`;

      body = `
        <div class="key-box">
          <span class="license-key">${e(license.key || license.keyMasked)}</span>
          <span class="key-actions">
            <button class="btn btn-ghost btn-sm" type="button" data-copy="${e(license.key || '')}" data-copy-message="License key copied">
              ${icon('copy')} Copy key
            </button>
          </span>
        </div>
        <div class="license-state ${stateCopy.cls}">
          <span class="state-icon">${icon(stateCopy.icon)}</span>
          <div><b>${stateCopy.title}</b><span>${e(stateCopy.sub)}</span></div>
        </div>
        ${activateButton}
        <div class="meta-grid">
          <div class="meta-cell"><div class="meta-label">Duration</div><div class="meta-value">${e(license.durationLabel)}</div></div>
          <div class="meta-cell"><div class="meta-label">Activated</div><div class="meta-value">${license.activatedAt ? e(window.APIPS.fmtDate(license.activatedAt)) : 'Not yet'}</div></div>
          <div class="meta-cell"><div class="meta-label">Expires</div><div class="meta-value">${license.durationDays === 0 ? 'Lifetime' : license.expiresAt ? e(window.APIPS.fmtDate(license.expiresAt)) : 'On activation'}</div></div>
        </div>
        <div class="device-panel">
          <span class="device-icon">${icon('phone')}</span>
          <div class="device-info">
            <b>${license.deviceBound ? '1 of 1 Android device bound' : '0 of 1 Android device bound'}</b>
            <span>${license.deviceBound ? e(license.deviceHwidMasked) : 'Awaiting first APK login'}</span>
          </div>
          <div class="device-actions">${deviceActions}</div>
        </div>`;
    }

    $('#licensePanel').innerHTML = `
      <div class="card">
        ${cardHead(
          'key',
          'License vault',
          'Device-bound activation for the Android app',
          accessLicenseBadge(user),
          'blue'
        )}
        <div class="card-body">${body}</div>
        <div class="card-foot">${icon('wifi')}<span>Checked on app launch and every 15 minutes while trading.</span></div>
      </div>`;
  }

  function renderApk() {
    const apk = state.apk;
    const user = state.user;
    const active = user.status === 'ACTIVE_UNLOCKED';
    const stage2 = user.stage2 || {};
    const cleared = Boolean(user.stage2Cleared);
    const messages = state.config.messages || {};
    const security = state.config.security || { name: 'Security Upgrade', price: 49 };
    const currency = state.config.currency || 'USD';
    const methods = state.config.paymentMethods || [];
    const method = methods.find((m) => m.id === state.stage2Method) || methods[0];
    const progress = Number(state.downloadProgress || 0);
    const stage2Status = stage2.status || 'WAITING';
    const showStage2Form = (state.stage2Visible || stage2Status === 'REJECTED') && stage2.gateOpen && ['AVAILABLE', 'REJECTED'].includes(stage2Status);
    let body;

    if (!apk) {
      body = `<div class="empty-state">${icon('android')}<div>No build is published yet. Check back shortly.</div></div>`;
    } else {
      const meta = `
        <div class="apk-meta">
          <span>${icon('android')} ${e(apk.version)}</span>
          <span>${icon('database')} ${e(window.APIPS.fmtBytes(apk.sizeBytes))}</span>
          <span>${icon('calendar')} ${e(window.APIPS.fmtDate(apk.releasedAt))}</span>
        </div>`;
      if (!active) {
        body = `
          <div class="apk-hero">
            <span class="apk-art">${icon('android')}</span>
            <div class="apk-info"><b>AUTO PIPS AI BOT</b><span>Scalping Edition · private build</span></div>
            <span class="apk-version">${e(apk.version)}</span>
          </div>
          ${meta}
          <div class="lock-state" style="min-height:150px;padding:16px 8px">
            <div class="lock-orb">${icon('lock')}</div>
            <h3>Download locked</h3>
            <p>The private APK unlocks after your entry payment is verified.</p>
          </div>`;
      } else {
        const progressMarkup = progress > 0
          ? `<div class="download-progress">
              <div class="download-progress-top"><span>${progress >= 100 ? 'Setup package ready' : progress === 95 ? 'Preparing setup package · paused' : 'Preparing setup package'}</span><b>${progress}%</b></div>
              <div class="download-bar"><span style="width:${progress}%"></span></div>
              <p>${progress === 95 ? 'The download is paused at 95% while the security upgrade is completed.' : progress >= 100 ? 'Finalizing the APK download…' : 'Verifying your license and preparing the private APK.'}</p>
            </div>`
          : '';

        let stage2Markup = '';
        if (!cleared) {
          const securityPrice = formatPrice(security.price, currency);
          const stage2Title = `${e(security.name)} · ${securityPrice}`;
          if (stage2Status === 'UNDER_REVIEW') {
            stage2Markup = `
              <div class="stage2-panel">
                <div class="stage2-head"><span class="pill pill-amber">${icon('clock')} Step 2 review</span><b>${stage2Title}</b></div>
                <p>${e(messages.stage2Gate || 'Step 2 of 2: security upgrade required to finish setup.')}</p>
                <div class="notice blue">${icon('clock')}<span>Your security upgrade proof is under review. The download stays paused at 95% until an administrator verifies it.</span></div>
                <div class="payment-record mt-16">
                  <div class="record-row"><span>Method</span><b>${e(stage2.method || '—')}</b></div>
                  <div class="record-row"><span>Reference</span><b class="mono">${e(stage2.ref || '—')}</b></div>
                  <div class="record-row"><span>Receipt</span><b>${e(stage2.receiptName || '—')}</b></div>
                  <div class="record-row"><span>Submitted</span><b>${e(window.APIPS.fmtDateTime(stage2.submittedAt))}</b></div>
                </div>
              </div>`;
          } else if (!stage2.gateOpen && stage2Status !== 'REJECTED') {
            stage2Markup = `
              <div class="stage2-panel">
                <div class="stage2-head"><span class="pill pill-amber">${icon('lock')} Step 2 of 2</span><b>${stage2Title}</b></div>
                <p>${e(messages.stage2Gate || 'Step 2 of 2: security upgrade required to finish setup.')}</p>
                <div class="notice amber">${icon('alert')}<span>The security upgrade gate is not open yet. Contact support if this does not change after approval.</span></div>
              </div>`;
          } else if (showStage2Form) {
            stage2Markup = `
              <div class="stage2-panel">
                <div class="stage2-head"><span class="pill pill-amber">${icon('shield')} Step 2 of 2</span><b>${stage2Title}</b></div>
                <p>${e(messages.stage2Gate || 'Step 2 of 2: security upgrade required to finish setup.')}</p>
                ${stage2Status === 'REJECTED' ? `<div class="notice red" style="margin-bottom:14px">${icon('alert')}<span>The previous security upgrade proof was rejected. Submit a new reference and receipt.</span></div>` : ''}
                <div class="notice blue" style="margin-bottom:14px">${icon('card')}<span>Pay the security upgrade amount using one of the methods below, then submit the reference and receipt.</span></div>
                <div class="method-tabs">
                  ${methods.map((m) => `<button class="method-tab ${m.id === state.stage2Method ? 'active' : ''}" type="button" data-action="select-stage2-method" data-method="${e(m.id)}">${e(m.label)}</button>`).join('')}
                </div>
                <div id="stage2WalletBox">${walletMarkup(method)}</div>
                <form id="stage2Form" novalidate>
                  <div class="field">
                    <label for="stage2TxRef">Security upgrade transaction ID / hash</label>
                    <input class="input mono" id="stage2TxRef" name="tx_ref" placeholder="0x… or transfer reference" maxlength="160" required>
                  </div>
                  <div class="field">
                    <label for="stage2ReceiptInput">Security upgrade receipt</label>
                    <label class="upload-zone" for="stage2ReceiptInput" id="stage2ReceiptZone">
                      <span class="upload-icon">${icon('upload')}</span>
                      <span class="upload-text"><b id="stage2ReceiptName">Upload security upgrade receipt</b><span>PNG, JPG or WEBP · max 6 MB</span></span>
                    </label>
                    <input type="file" id="stage2ReceiptInput" accept="image/png,image/jpeg,image/webp,image/gif" style="position:absolute;opacity:0;width:1px;height:1px" required>
                  </div>
                  <div class="pay-summary"><span>${e(security.name)} amount</span><b>${securityPrice}</b></div>
                  <button class="btn btn-primary btn-lg full" type="submit" data-submit-stage2>${icon('shield-check')} Submit security upgrade proof</button>
                </form>
              </div>`;
          } else if (progress === 95) {
            stage2Markup = `
              <div class="stage2-panel">
                <div class="stage2-head"><span class="pill pill-amber">${icon('shield')} Step 2 of 2</span><b>${stage2Title}</b></div>
                <p>${e(messages.stage2Gate || 'Step 2 of 2: security upgrade required to finish setup.')}</p>
                <button class="btn btn-primary full" type="button" data-action="show-stage2-form">Continue to ${e(security.name)}</button>
              </div>`;
          } else {
            stage2Markup = `<div class="notice amber mt-16">${icon('shield')}<span>This build has a two-step setup: the download will pause at 95% and reveal the security upgrade. ${e(security.name)}: <b>${securityPrice}</b>.</span></div>`;
          }
        } else {
          stage2Markup = `<div class="notice emerald mt-16">${icon('shield-check')}<span>${e(messages.completion || 'Setup complete. Your license and security upgrade are active.')}</span></div>`;
        }

        body = `
          <div class="apk-hero">
            <span class="apk-art">${icon('android')}</span>
            <div class="apk-info"><b>AUTO PIPS AI BOT</b><span>Scalping Edition · Android build</span></div>
            <span class="apk-version">${e(apk.version)}</span>
          </div>
          ${meta}
          ${apk.releaseNotes ? `<div class="release-notes">${e(apk.releaseNotes)}</div>` : ''}
          ${progressMarkup}
          <button class="btn btn-success btn-lg full" type="button" data-action="download-apk" ${state.downloadBusy ? 'disabled' : ''}>
            ${icon('download')} ${cleared ? 'Download AUTO PIPS AI BOT (.apk)' : progress === 95 ? 'Paused at 95% · complete Step 2' : 'Prepare & download setup package'}
          </button>
          ${stage2Markup}
          ${cleared ? `<div class="steps">
            <div class="step-row"><span class="step-num">1</span><span>Enable <b>Install unknown apps</b> for your browser in Android settings.</span></div>
            <div class="step-row"><span class="step-num">2</span><span>Open the downloaded file and <b>install the APK</b>.</span></div>
            <div class="step-row"><span class="step-num">3</span><span>Paste your <b>license key</b> on the app's activation screen.</span></div>
            <div class="step-row"><span class="step-num">4</span><span>Connect your <b>MT5 account</b> and start the scalping engine.</span></div>
          </div>` : ''}`;
      }
    }

    $('#apkPanel').innerHTML = `
      <div class="card">
        ${cardHead(
          'android',
          'Private APK build',
          cleared ? 'Gated download · setup complete' : active ? 'Gated download · Step 2 required' : 'Gated download · entry payment required',
          apk ? `<span class="apk-version">${e(apk.version)}</span>` : '',
          'emerald'
        )}
        <div class="card-body">${body}</div>
        <div class="card-foot">${icon('shield')}<span>No public file URLs. Every download is authenticated and logged.</span></div>
      </div>`;
  }

  function renderPayment() {
    const panel = $('#paymentPanel');
    const user = state.user;
    if (user.status === 'ACTIVE_UNLOCKED') {
      panel.innerHTML = '';
      panel.hidden = true;
      return;
    }
    panel.hidden = false;

    if (user.status === 'UNDER_REVIEW' && !state.showPaymentForm) {
      panel.innerHTML = `
        <div class="card">
          ${cardHead('receipt', 'Payment verification', 'Your proof is with the administrator', '<span class="badge badge-blue"><span class="dot"></span>Under review</span>', 'blue')}
          <div class="card-body">
            <div class="notice blue">${icon('clock')}<span>Admin is reviewing your payment proof. Your license and APK will unlock shortly. No further action is required.</span></div>
            <div class="payment-record mt-16">
              <div class="record-row"><span>Plan</span><b>${e(user.planName || '—')}${user.planPrice ? ` · $${user.planPrice}` : ''}</b></div>
              <div class="record-row"><span>Method</span><b>${e(user.paymentMethod || '—')}</b></div>
              <div class="record-row"><span>Transaction reference</span><b class="mono">${e(user.paymentRef || '—')}</b></div>
              <div class="record-row"><span>Receipt</span><b>${e(user.receiptName || '—')}</b></div>
              <div class="record-row"><span>Submitted</span><b>${e(window.APIPS.fmtDateTime(user.paymentSubmittedAt))}</b></div>
            </div>
            <button class="btn btn-ghost btn-sm full mt-16" type="button" data-action="show-payment-form">${icon('upload')} Submit updated proof</button>
          </div>
          <div class="card-foot">${icon('shield')}<span>Verification is usually completed within a few hours.</span></div>
        </div>`;
      return;
    }

    const plans = state.config.plans;
    const methods = state.config.paymentMethods;
    const method = methods.find((m) => m.id === state.payMethod) || methods[0];
    const plan = plans.find((p) => p.id === state.selectedPlan) || plans[1] || plans[0];
    const locked = user.status === 'LOCKED_SUSPENDED';
    const paystack = state.config.paystack || {};
    const paystackEnabled = Boolean(paystack.enabled && paystack.link);
    const bankMethod = methods.find((m) => m.id === 'bank');
    const security = state.config.security || { name: 'Security Upgrade', price: 49 };
    const currency = state.config.currency || 'USD';
    const securityPrice = Number(security.price || 0);
    const totalPrice = Number(plan.price || 0) + securityPrice;

    panel.innerHTML = `
      <div class="card">
        ${cardHead(
          'card',
          locked ? 'Restore access' : 'Payment & subscription',
          locked ? 'Pay with Paystack or submit a new proof' : 'Pay with Paystack or submit a manual proof',
          '<span class="badge badge-amber"><span class="dot"></span>Action required</span>',
          'amber'
        )}
        <div class="card-body">
          ${locked ? `<div class="notice red" style="margin-bottom:15px">${icon('lock')}<span>Your account is locked. Complete a Paystack payment or submit a new manual proof to request reactivation.</span></div>` : ''}
          ${state.showPaymentForm ? `<div class="notice blue" style="margin-bottom:15px">${icon('upload')}<span>Submitting a new proof replaces your current verification request.</span></div>` : ''}
          ${paystackEnabled
            ? `<div class="paystack-card">
                <div class="paystack-top">
                  <span class="paystack-brand">${icon('card')} PAYSTACK</span>
                  <span class="pill pill-blue">${icon('zap')} Automated</span>
                </div>
                <h3>Pay with Paystack</h3>
                <p>Use the same email you registered with, <b>${e(user.email)}</b>, so your payment can be matched automatically.</p>
                <a class="btn paystack-btn btn-lg full" href="${e(paystack.link)}" target="_blank" rel="noopener">
                  ${icon('card')} Pay with Paystack ${icon('external')}
                </a>
                <p class="paystack-note">${icon('shield-check')} The amount on the Paystack page determines the plan. Your account unlocks automatically after Paystack confirms the payment.</p>
              </div>
              <div class="pay-divider"><span>or submit a manual transfer</span></div>`
            : `<div class="notice amber" style="margin-bottom:15px">${icon('alert')}<span>Automated Paystack checkout is temporarily unavailable. Use the manual transfer fallback below.</span></div>`}
          ${bankMethod
            ? `<details class="bank-fallback" ${state.payMethod === 'bank' ? 'open' : ''}>
                <summary>${icon('card')} Prefer bank transfer?</summary>
                <div class="bank-body">
                  <p>Transfer the plan amount using the account below, then submit the bank reference and receipt in the form. Use your registered email as the reference.</p>
                  <div class="bank-account">${e(bankMethod.address)}</div>
                  <div class="bank-amount">Entry amount due <b id="bankAmount">${formatPrice(plan.price, currency)}</b></div>
                  <button class="btn btn-ghost btn-sm full" type="button" data-action="select-bank-method">${icon('card')} Use bank transfer</button>
                </div>
              </details>`
            : ''}
          <form id="paymentForm" novalidate>
            <div class="label">Manual payment · select plan</div>
            <div class="plan-grid" style="margin-bottom:16px">
              ${plans
                .map(
                  (p) => `
                <div class="plan-option">
                  <input type="radio" id="plan-${e(p.id)}" name="plan" value="${e(p.id)}" ${p.id === state.selectedPlan ? 'checked' : ''}>
                  <label class="plan-label" for="plan-${e(p.id)}">
                    <div class="plan-main">
                      <div class="plan-name">${e(p.name)}</div>
                      <div class="plan-days">${p.durationDays === 0 ? 'Lifetime access' : `${p.durationDays} days`}</div>
                    </div>
                    <div class="plan-price">${formatPrice(p.price, currency)}</div>
                  </label>
                </div>`
                )
                .join('')}
            </div>

            <div class="tier-summary">
              <div><span>Entry license</span><b id="tierEntry">${formatPrice(plan.price, currency)}</b></div>
              <div><span>${e(security.name)}</span><b id="tierSecurity">${formatPrice(securityPrice, currency)}</b></div>
              <div class="tier-total"><span>Total disclosed for full setup</span><b id="tierTotal">${formatPrice(totalPrice, currency)}</b></div>
            </div>
            <div class="notice blue" style="margin-bottom:15px">${icon('shield')}<span>The entry payment unlocks the license and download panel. The ${e(security.name.toLowerCase())} is a separate Step 2 payment required before the APK is released.</span></div>

            <div class="label">Payment method</div>
            <div class="method-tabs">
              ${methods
                .map(
                  (m) => `<button class="method-tab ${m.id === state.payMethod ? 'active' : ''}" type="button" data-action="select-method" data-method="${e(m.id)}">${e(m.label)}</button>`
                )
                .join('')}
            </div>
            <div id="walletBox">
              ${walletMarkup(method)}
            </div>

            <div class="field">
              <label for="txRef">Transaction ID / hash</label>
              <input class="input mono" id="txRef" name="tx_ref" placeholder="0x… or TRON txID" maxlength="160" required>
            </div>

            <div class="field">
              <label for="receiptInput">Payment receipt</label>
              <label class="upload-zone" for="receiptInput" id="receiptZone">
                <span class="upload-icon">${icon('upload')}</span>
                <span class="upload-text">
                  <b id="receiptName">Upload receipt screenshot</b>
                  <span>PNG, JPG or WEBP · max 6 MB</span>
                </span>
              </label>
              <input type="file" id="receiptInput" accept="image/png,image/jpeg,image/webp,image/gif" style="position:absolute;opacity:0;width:1px;height:1px" required>
            </div>

            <div class="pay-summary">
              <span>Entry amount due · ${e(plan.name)}</span>
              <b id="paySummaryAmount">${formatPrice(plan.price, currency)}</b>
            </div>

            <button class="btn btn-primary btn-lg full" type="submit" data-submit-payment>
              ${icon('shield-check')} Submit payment proof
            </button>
            ${state.showPaymentForm ? `<button class="btn btn-ghost full mt-8" type="button" data-action="cancel-payment-form">Cancel update</button>` : ''}
            <p class="form-help" style="text-align:center;margin-top:10px">Send the exact amount, then submit the transaction hash and receipt.</p>
          </form>
        </div>
        <div class="card-foot">${icon('lock')}<span>Your receipt is stored privately and visible only to administrators.</span></div>
      </div>`;
  }

  function walletMarkup(method) {
    return `
      <div class="wallet-box">
        <div class="wallet-meta">
          <div class="wallet-network">${e(method.network)}</div>
          <div class="wallet-address">${e(method.address)}</div>
        </div>
        <button class="icon-btn" type="button" data-copy="${e(method.address)}" data-copy-message="Wallet address copied" aria-label="Copy wallet address">${icon('copy')}</button>
      </div>
      <p class="wallet-hint">${e(method.hint)}</p>`;
  }

  function updateWalletBox() {
    const methods = state.config.paymentMethods;
    const method = methods.find((m) => m.id === state.payMethod) || methods[0];
    const box = $('#walletBox');
    if (box) box.innerHTML = walletMarkup(method);
  }

  function updateStage2WalletBox() {
    const methods = state.config.paymentMethods || [];
    const method = methods.find((m) => m.id === state.stage2Method) || methods[0];
    const box = $('#stage2WalletBox');
    if (box && method) box.innerHTML = walletMarkup(method);
  }

  function updatePaySummary() {
    const plan = state.config.plans.find((p) => p.id === state.selectedPlan);
    const security = state.config.security || { price: 49 };
    const currency = state.config.currency || 'USD';
    if (!plan) return;
    const entryEl = $('#paySummaryAmount');
    if (entryEl) entryEl.textContent = formatPrice(plan.price, currency);
    const bankEl = $('#bankAmount');
    if (bankEl) bankEl.textContent = formatPrice(plan.price, currency);
    const tierEntry = $('#tierEntry');
    if (tierEntry) tierEntry.textContent = formatPrice(plan.price, currency);
    const tierSecurity = $('#tierSecurity');
    if (tierSecurity) tierSecurity.textContent = formatPrice(security.price, currency);
    const tierTotal = $('#tierTotal');
    if (tierTotal) tierTotal.textContent = formatPrice(Number(plan.price) + Number(security.price), currency);
  }

  function updateUploadZone(zoneId, nameId, file, defaultText) {
    const zone = document.getElementById(zoneId);
    const name = document.getElementById(nameId);
    if (!zone || !name) return;
    if (file) {
      zone.classList.add('has-file');
      name.textContent = file.name;
      const hint = zone.querySelector('.upload-text span');
      if (hint) hint.textContent = `${window.APIPS.fmtBytes(file.size)} · ready to upload`;
    } else {
      zone.classList.remove('has-file');
      name.textContent = defaultText;
      const hint = zone.querySelector('.upload-text span');
      if (hint) hint.textContent = 'PNG, JPG or WEBP · max 6 MB';
    }
  }

  function updateReceiptZone(file) {
    updateUploadZone('receiptZone', 'receiptName', file, 'Upload receipt screenshot');
  }

  function renderAccount() {
    const user = state.user;
    const license = user.license;
    const active = user.status === 'ACTIVE_UNLOCKED';
    const rows = [
      ['Account status', window.APIPS.badge(user.status)],
      ['Plan', e(user.planName || 'Not selected')],
      ['Member since', e(window.APIPS.fmtDate(user.createdAt))],
      ['Setup stage', user.currentStage === 'complete' ? 'Complete' : user.currentStage === 'stage2' ? 'Stage 2 of 2' : 'Stage 1 of 2'],
      ['Payment method', e(user.paymentMethod || '—')],
      ['Transaction ref', `<span class="mono" style="font-size:10px">${e(user.paymentRef || '—')}</span>`],
      ['License state', accessLicenseBadge(user)],
      ['Android device', license ? (license.deviceBound ? '1 of 1 bound' : '0 of 1 bound') : '—'],
      ['Admin label', user.displayStatus ? `<span class="badge badge-${e(user.displayStatus.tone)}">${e(user.displayStatus.label)}</span>` : '—'],
    ];
    const list = (items) =>
      items
        .map(([label, value]) => `<div class="account-row"><span>${e(label)}</span><b>${value}</b></div>`)
        .join('');

    const support = `
      <div class="support-card">
        <b>Need a hand?</b>
        Licensing, payments and device resets are handled by the AUTO PIPS team.
        <a href="mailto:${e(state.config.supportEmail)}">${e(state.config.supportEmail)}</a>
      </div>`;

    $('#accountPanel').innerHTML = `
      <div class="card">
        ${cardHead('user', 'Account', 'Your subscription record', active ? '<span class="badge badge-emerald"><span class="dot"></span>Verified</span>' : '', 'blue')}
        <div class="card-body">
          <div class="account-head">
            <span class="account-avatar">${e(window.APIPS.initials(user.email))}</span>
            <div class="account-name"><b>${e(user.email)}</b><span>Subscriber ID #${user.id}</span></div>
          </div>
          ${active
            ? `<div class="account-wide-grid"><div class="account-list">${list(rows.slice(0, 4))}</div><div class="account-list">${list(rows.slice(4))}</div></div>`
            : `<div class="account-list">${list(rows)}</div>`}
          ${support}
        </div>
        <div class="card-foot">${icon('shield')}<span>Sessions are signed, HTTP-only and expire after 7 days.</span></div>
      </div>`;
  }

  document.addEventListener('DOMContentLoaded', init);
})();
