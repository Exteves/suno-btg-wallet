// Read-only view of the collection's health, for `daily:status` and the
// notification that runs after each scheduled collection.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync } from 'node:fs';

export const STALE_HOURS = 48;
export const LOGIN_WARN_HOURS = 48;
const brDate = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(date);

// Days in the last `days` (today excluded: its collection may not have run yet)
// with no collection that stored data.
export function missingDates(dataDates, now = new Date(), days = 14) {
  const have = new Set(dataDates);
  const first = [...have].sort()[0];
  const out = [];
  for (let i = days; i >= 1; i--) {
    const d = brDate(new Date(now.getTime() - i * 86400000));
    if (first && d > first && !have.has(d)) out.push(d);
  }
  return out;
}

// Insistent alert, re-sent by suno-alerta.timer until the cause is gone.
// meta: { login_expires_at } from privado/auth/suno.session.meta.json.
export function alertFor(health, meta, now = new Date()) {
  const last = health?.recent?.[0]?.status;
  const days = Number.isFinite(health?.hoursSinceData) ? Math.floor(health.hoursSinceData / 24) : null;
  const gap = days === null ? '' : ` Sem dados novos há ${days} dia(s).`;
  const expires = meta?.login_expires_at ? new Date(meta.login_expires_at) : null;
  if (last === 'login_required' || !meta || (expires && expires <= now)) {
    return { level: 'login', title: 'Suno: faça login', message: `O login da Suno expirou; a coleta diária está parada. Rode "npm run suno:login" num terminal.${gap}` };
  }
  if (health?.hoursSinceData > 30) return { level: 'stale', title: 'Suno: coleta atrasada', message: `Veja "npm run daily:status".${gap}` };
  if (expires && expires - now < LOGIN_WARN_HOURS * 3600000) {
    const hours = Math.max(1, Math.round((expires - now) / 3600000));
    const when = expires.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return { level: 'expiring', title: `Suno: login expira em ${hours}h`, message: `Expira ${when}. Renove antes: "npm run suno:login" num terminal (leva 1 min).` };
  }
  return null;
}

export function readHealth(dbPath, { now = new Date(), since = null } = {}) {
  if (!existsSync(dbPath)) return { exists: false };
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const recent = db.prepare(`SELECT id, trigger, status, started_at, finished_at, collection_date FROM runs
      ORDER BY id DESC LIMIT 7`).all().map(row => ({ ...row }));
    const lastData = db.prepare(`SELECT max(started_at) AS at FROM runs WHERE status IN ('captured','partial')`).get().at;
    const lastCaptured = db.prepare(`SELECT max(started_at) AS at FROM runs WHERE status='captured'`).get().at;
    const hoursSince = at => at ? (now - new Date(at)) / 3600000 : Infinity;
    let content = null;
    try {
      content = Object.fromEntries(db.prepare(`SELECT coalesce(c.status, 'pendente') AS status, count(*) n
        FROM items i LEFT JOIN report_contents c ON c.report_key=i.item_key
        WHERE i.kind='report' AND (c.report_key IS NOT NULL OR ? IS NULL OR i.published >= ?) GROUP BY 1`).all(since, since)
        .map(row => [row.status, row.n]));
    } catch { /* Database from before report contents existed. */ }
    const totals = Object.fromEntries(['reports', 'wallet_positions', 'coverage_daily', 'funds_daily'].map(view => {
      try {
        const sql = view === 'reports' ? 'SELECT count(*) n FROM reports'
          : `SELECT count(*) n FROM ${view} WHERE collection_date=(SELECT max(collection_date) FROM ${view})`;
        return [view, db.prepare(sql).get().n];
      } catch { return [view, null]; }
    }));
    const dataDates = db.prepare(`SELECT DISTINCT collection_date d FROM runs WHERE status IN ('captured','partial')`).all().map(r => r.d);
    return { exists: true, recent, lastData, lastCaptured, hoursSinceData: hoursSince(lastData), missingDates: missingDates(dataDates, now),
      stale: hoursSince(lastData) > STALE_HOURS, content, totals, dbBytes: statSync(dbPath).size };
  } finally {
    db.close();
  }
}

// Message for the Windows notification after a scheduled run (null = silent).
export function notificationFor(exitStatus, health) {
  const code = String(exitStatus ?? '');
  const days = Number.isFinite(health?.hoursSinceData) ? Math.floor(health.hoursSinceData / 24) : null;
  const stale = health?.stale ? (days === null ? ' Nenhuma coleta completa registrada.' : ` Última coleta com dados há ${days} dia(s).`) : '';
  if (code === '3') return { title: 'Suno: login necessário', message: `A sessão expirou. Rode "npm run daily" num terminal e faça login.${stale}` };
  if (code === '2') return { title: 'Suno: coleta parcial', message: `Dados gravados com avisos. Veja "npm run daily:status".${stale}` };
  if (code !== '0' && code !== '4') return { title: 'Suno: coleta falhou', message: `Veja "npm run daily:status" e "journalctl --user -u suno-daily".${stale}` };
  if (health?.stale) return { title: 'Suno: coleta atrasada', message: stale.trim() };
  return null;
}
