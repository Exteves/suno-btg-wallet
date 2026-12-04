// When the Suno login itself expires. The site keeps the login in cookies
// named "<…>.idToken", set at login with a fixed 7-day expiry that the daily
// collection does not extend (seen 2026-11-23 → lost 2026-12-01; login on
// 2026-12-04 12:52 UTC → cookie expiry 2026-12-11 12:52 UTC). Only the cookie
// expiry attribute is read: never token contents. The metadata file holds a
// date, nothing secret, and stays in privado/auth/.
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';

export function loginExpiry(state) {
  const times = (state?.cookies || []).filter(c => /\.idToken$/.test(c.name) && c.expires > 0).map(c => c.expires * 1000);
  return times.length ? Math.min(...times) : null;
}

export function writeSessionMeta(path, state, now = Date.now()) {
  const expires = loginExpiry(state);
  const meta = { saved_at: new Date(now).toISOString(), login_expires_at: expires ? new Date(expires).toISOString() : null };
  writeFileSync(`${path}.tmp`, JSON.stringify(meta), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  return meta;
}

export function readSessionMeta(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

export function forgetSessionMeta(path) { rmSync(path, { force: true }); }
