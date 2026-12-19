/* Shared portal utilities */
(function () {
  'use strict';

  const APIPS = {};

  APIPS.icon = function (name, className) {
    const cls = ['ic', className].filter(Boolean).join(' ');
    return `<svg class="${cls}" aria-hidden="true"><use href="/icons.svg#i-${name}"></use></svg>`;
  };

  APIPS.escape = function (value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };
  APIPS.attr = APIPS.escape;

  APIPS.STATUS = {
    PENDING_PAYMENT: { label: 'Pending payment', tone: 'amber', badge: 'badge-amber' },
    UNDER_REVIEW: { label: 'Under review', tone: 'blue', badge: 'badge-blue' },
    ACTIVE_UNLOCKED: { label: 'Active & unlocked', tone: 'emerald', badge: 'badge-emerald' },
    LOCKED_SUSPENDED: { label: 'Locked out', tone: 'red', badge: 'badge-red' },
  };

  APIPS.LICENSE_STATUS = {
    READY_TO_ACTIVATE: { label: 'Ready to activate', tone: 'amber', badge: 'badge-amber' },
    ACTIVE: { label: 'Activated', tone: 'emerald', badge: 'badge-emerald' },
    REVOKED: { label: 'Revoked', tone: 'red', badge: 'badge-red' },
    EXPIRED: { label: 'Expired', tone: 'red', badge: 'badge-red' },
  };

  APIPS.badge = function (status, kind) {
    const map = kind === 'license' ? APIPS.LICENSE_STATUS : APIPS.STATUS;
    const meta = map[status] || { label: status || 'Unknown', badge: 'badge-slate' };
    return `<span class="badge ${meta.badge}"><span class="dot"></span>${APIPS.escape(meta.label)}</span>`;
  };

  APIPS.licenseBadge = function (status) {
    const meta = APIPS.LICENSE_STATUS[status] || { label: status || 'None', badge: 'badge-slate' };
    return `<span class="badge ${meta.badge}"><span class="dot"></span>${APIPS.escape(meta.label)}</span>`;
  };

  APIPS.fmtBytes = function (bytes) {
    const n = Number(bytes || 0);
    if (!n) return '—';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  APIPS.fmtDate = function (iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  };

  APIPS.fmtDateTime = function (iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  };

  APIPS.timeAgo = function (iso) {
    if (!iso) return '—';
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '—';
    const diff = Date.now() - then;
    const future = diff < 0;
    const abs = Math.abs(diff);
    const mins = Math.round(abs / 60000);
    if (mins < 1) return future ? 'in a moment' : 'just now';
    if (mins < 60) return future ? `in ${mins}m` : `${mins}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return future ? `in ${hours}h` : `${hours}h ago`;
    const days = Math.round(hours / 24);
    if (days < 30) return future ? `in ${days}d` : `${days}d ago`;
    return APIPS.fmtDate(iso);
  };

  APIPS.initials = function (email) {
    const name = String(email || 'A').split('@')[0].replace(/[^a-z0-9]/gi, '');
    return (name.slice(0, 1) || 'A').toUpperCase();
  };

  APIPS.api = async function (path, options) {
    const opts = options || {};
    const init = {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      headers: Object.assign({ Accept: 'application/json' }, opts.headers || {}),
    };
    if (opts.body !== undefined) {
      if (opts.body instanceof FormData) {
        init.body = opts.body;
      } else {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(opts.body);
      }
    }
    const res = await fetch(path, init);
    const textBody = await res.text();
    let data = null;
    try {
      data = textBody ? JSON.parse(textBody) : null;
    } catch {
      data = { message: textBody || 'Unexpected server response.' };
    }
    if (!res.ok) {
      const error = new Error((data && data.message) || `Request failed (${res.status})`);
      error.status = res.status;
      error.data = data;
      throw error;
    }
    return data;
  };

  APIPS.toast = function (message, type) {
    const root = document.getElementById('toastRoot');
    if (!root) return;
    const tone = type || 'info';
    const icon = tone === 'success' ? 'check' : tone === 'error' ? 'alert' : 'shield';
    const el = document.createElement('div');
    el.className = `toast ${tone}`;
    el.innerHTML = `${APIPS.icon(icon)}<span>${APIPS.escape(message)}</span>`;
    root.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 220);
    }, 4200);
  };

  APIPS.copy = async function (value, message) {
    const textValue = String(value == null ? '' : value);
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(textValue);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const area = document.createElement('textarea');
        area.value = textValue;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        copied = document.execCommand('copy');
        area.remove();
      } catch {
        copied = false;
      }
    }
    if (copied) {
      APIPS.toast(message || 'Copied to clipboard', 'success');
      return true;
    }
    APIPS.toast('Could not access the clipboard. Copy manually.', 'error');
    return false;
  };

  let modalEscHandler = null;

  APIPS.modal = function (options) {
    const root = document.getElementById('modalRoot');
    if (!root) return null;
    const wide = options.wide ? ' wide' : '';
    root.innerHTML = `
      <div class="modal-overlay" data-modal-overlay>
        <div class="modal${wide}" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
          <div class="modal-head">
            <div>
              <h3 id="modalTitle">${APIPS.escape(options.title || '')}</h3>
              ${options.subtitle ? `<p>${APIPS.escape(options.subtitle)}</p>` : ''}
            </div>
            <button type="button" class="icon-btn" data-close aria-label="Close">${APIPS.icon('x')}</button>
          </div>
          <div class="modal-body">${options.body || ''}</div>
          ${options.footer ? `<div class="modal-foot">${options.footer}</div>` : ''}
        </div>
      </div>`;
    const overlay = root.querySelector('[data-modal-overlay]');
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) APIPS.closeModal();
    });
    overlay.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', APIPS.closeModal));
    if (modalEscHandler) document.removeEventListener('keydown', modalEscHandler);
    modalEscHandler = (event) => {
      if (event.key === 'Escape') APIPS.closeModal();
    };
    document.addEventListener('keydown', modalEscHandler);
    const firstInput = overlay.querySelector('input, select, textarea');
    if (firstInput) setTimeout(() => firstInput.focus(), 60);
    return overlay;
  };

  APIPS.closeModal = function () {
    const root = document.getElementById('modalRoot');
    if (root) root.innerHTML = '';
    if (modalEscHandler) {
      document.removeEventListener('keydown', modalEscHandler);
      modalEscHandler = null;
    }
  };

  APIPS.confirm = function (options) {
    return new Promise((resolve) => {
      const overlay = APIPS.modal({
        title: options.title,
        subtitle: options.subtitle,
        body: `<p class="muted" style="font-size:13px;line-height:1.7">${APIPS.escape(options.message)}</p>`,
        footer: `
          <button type="button" class="btn btn-ghost" data-confirm-no>${APIPS.escape(options.cancelLabel || 'Cancel')}</button>
          <button type="button" class="btn ${options.danger ? 'btn-danger' : 'btn-primary'}" data-confirm-yes>${APIPS.escape(options.confirmLabel || 'Confirm')}</button>`,
      });
      const finish = (value) => {
        APIPS.closeModal();
        resolve(value);
      };
      overlay.querySelector('[data-confirm-no]').addEventListener('click', () => finish(false));
      overlay.querySelector('[data-confirm-yes]').addEventListener('click', () => finish(true));
    });
  };

  APIPS.debounce = function (fn, wait) {
    let timer;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), wait || 250);
    };
  };

  APIPS.setLoading = function (button, loading, label) {
    if (!button) return;
    if (loading) {
      button.dataset.original = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `<span class="spinner" style="width:14px;height:14px;border-width:2px;margin:0"></span><span>${APIPS.escape(label || 'Working…')}</span>`;
    } else {
      button.disabled = false;
      if (button.dataset.original) button.innerHTML = button.dataset.original;
    }
  };

  window.APIPS = APIPS;
})();
