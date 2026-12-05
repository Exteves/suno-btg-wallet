// When the Suno login expires, from the expiry attribute of the "<…>.idToken"
// cookie (never the token contents). Observed: 7 days ahead of the last token
// refresh — a collection on 2026-12-05 moved it from 11/12 to 12/12 — so a
// daily collection normally extends it. The 01/12 logout happened anyway and
// remains unexplained; the alerts cover both cases. The metadata file holds a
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
