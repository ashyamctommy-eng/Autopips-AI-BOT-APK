'use strict';

/**
 * Mock MT5 connection service for the API Setup MVP.
 *
 * No real broker connection is attempted. This release intentionally returns a
 * controlled failed-connection result so the subscriber is directed to complete
 * the security-fee step with the administrator. Credentials passed to connect()
 * are never logged, persisted or returned.
 */

const SECURITY_SETUP_CODE = 'SECURITY_SETUP_REQUIRED';
const SECURITY_SETUP_MESSAGE =
  'Security setup required: Your account has not yet been updated with the required security package. Please contact the administrator to complete the security-fee payment.';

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
    code: SECURITY_SETUP_CODE,
    status: SECURITY_SETUP_CODE,
    message: SECURITY_SETUP_MESSAGE,
    meta: { broker, server, login },
  };
}

module.exports = {
  connect,
  SECURITY_SETUP_CODE,
  SECURITY_SETUP_MESSAGE,
};
