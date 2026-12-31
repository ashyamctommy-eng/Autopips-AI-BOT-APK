'use strict';

/**
 * Mock MT5 connection service for the API Setup MVP.
 *
 * No real broker connection is attempted. This release intentionally returns a
 * controlled failed-connection result so the subscriber is directed to complete
 * the security-fee step with the administrator. Credentials passed to connect()
 * are never logged, persisted or returned.
 */

const SECURITY_UPDATE_CODE = 'SECURITY_UPDATE_REQUIRED';
const SECURITY_UPDATE_STATUS = 'SECURITY_UPDATE_REQUIRED';
const SECURITY_UPDATE_MESSAGE =
  'Connection could not be completed at 90%. A security update is required for this account. Your account has not yet been updated with the required security package. Please contact the admin to complete the security fee and update your account, then retry.';

async function connect(details = {}) {
  const broker = String(details.broker || '').trim();
  const server = String(details.server || '').trim();
  const login = String(details.login || '').trim();
  // details.password is accepted for the future adapter but intentionally unused.

  // Small delay so callers can show a "Connecting…" loading state.
  await new Promise((resolve) => setTimeout(resolve, 250));

  return {
    ok: false,
    connected: false,
    code: SECURITY_UPDATE_CODE,
    status: SECURITY_UPDATE_STATUS,
    progress: 90,
    message: SECURITY_UPDATE_MESSAGE,
    meta: { broker, server, login },
  };
}

module.exports = {
  connect,
  SECURITY_UPDATE_CODE,
  SECURITY_UPDATE_STATUS,
  SECURITY_UPDATE_MESSAGE,
  // Backwards-compatible aliases for older imports.
  SECURITY_SETUP_CODE: SECURITY_UPDATE_CODE,
  SECURITY_SETUP_MESSAGE: SECURITY_UPDATE_MESSAGE,
};
