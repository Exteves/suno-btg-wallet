// Direct API mode: instead of opening ~12 pages and clicking tabs, replay the
// exact data GETs the app made in the last complete browser crawl, with the
// session headers the app itself just used (memory only), a few at a time.
// The browser is still used to confirm the login and renew the token. A full
// browser crawl runs every `api.browserEveryDays` days (discovers new wallets
// and notices API changes), and any doubt here falls back to it in the same run.
import { setTimeout as sleep } from 'node:timers/promises';
import { classifyEndpoint } from './endpoints.js';

export function sectionOf(route, sections) {
  const matches = sections.filter(s => route === s.path || route.startsWith(`${s.path.replace(/\/+$/, '')}/`) || (s.discoverPrefix && route.startsWith(s.discoverPrefix)));
  return matches.sort((a, b) => b.path.length - a.path.length)[0]?.name ?? null;
}

// The last complete browser crawl and the distinct data URLs its pages loaded.
export function replayPlan(db, sections) {
  const run = db.prepare(`SELECT r.id, r.started_at FROM runs r WHERE r.status='captured'
    AND EXISTS (SELECT 1 FROM responses x WHERE x.run_id=r.id AND x.via='page') ORDER BY r.id DESC LIMIT 1`).get();
  if (!run) return null;
  // One request per distinct URL, credited to every section whose pages loaded
  // it (e.g. the funds list is loaded by almost every page).
  const byUrl = new Map();
  for (const row of db.prepare(`SELECT url, kind, page_route FROM responses WHERE run_id=? AND via='page' ORDER BY id`).all(run.id)) {
    const section = sectionOf(row.page_route || '', sections);
    const entry = byUrl.get(row.url) || { url: row.url, kind: row.kind, section, sections: [] };
    if (section && !entry.sections.includes(section)) entry.sections.push(section);
    byUrl.set(row.url, entry);
  }
  const entries = [...byUrl.values()];
  return { browserRunId: run.id, browserRunAt: run.started_at, entries };
}

// Stored URLs have the user's id replaced; put back the one seen in this run.
export function materialize(storedUrl, userId) {
  const url = storedUrl.replace(/\/\[REMOVIDO\](?=\/|$|\?)/g, userId ? `/${encodeURIComponent(userId)}` : '/[REMOVIDO]');
  return /REMOVIDO|%5B|\[/.test(url.split('?')[0]) ? null : url;
}

export function browserCrawlDue(plan, { now = Date.now(), everyDays = 7 } = {}) {
  if (!plan || !plan.entries.length) return 'sem varredura completa no navegador para repetir';
  const days = (now - Date.parse(plan.browserRunAt)) / 86400000;
  return days >= everyDays ? `última varredura completa no navegador há ${Math.floor(days)} dias` : null;
}

// fetchPage(url, options) → { status(), json() } (Playwright APIRequestContext).
// Returns { fallback: reason } when the browser crawl should take over.
export async function collectViaApi({ plan, fetchPage, recorder, config, log = () => {}, issue = () => {} }) {
  const headers = recorder.authHeaders;
  if (!headers?.['x-auth']) return { fallback: 'cabeçalhos da sessão indisponíveis' };
  const work = [];
  for (const entry of plan.entries) {
    const url = materialize(entry.url, recorder.userId);
    if (!url) return { fallback: 'identificador do usuário não observado nesta sessão' };
    const classified = classifyEndpoint(url, 'GET');
    if (classified.decision !== 'stored') continue; // rules changed since that crawl
    work.push({ ...entry, url, classified });
  }
  const stats = { requests: 0, stored: 0, errors: 0, bySection: {} };
  let fallback = null;
  let next = 0;
  const worker = async () => {
    while (!fallback && next < work.length) {
      const job = work[next++];
      let response;
      try { response = await fetchPage(job.url, { headers, failOnStatusCode: false, timeout: config.navigationTimeoutMs, maxRedirects: 0 }); }
      catch { stats.errors++; issue('API_REQUEST_FAILED', { template: job.classified.template }); continue; }
      stats.requests++;
      const status = response.status();
      if (status === 401 || status === 403) { recorder.authFailures++; fallback = `HTTP ${status} em ${job.classified.template}`; break; }
      if (status < 200 || status >= 300) {
        stats.errors++;
        issue('API_HTTP_ERROR', { template: job.classified.template, status });
        log(`HTTP ${status} em ${job.classified.shape} (API direta).`);
      } else {
        let body;
        try { body = await response.json(); } catch { stats.errors++; issue('API_NOT_JSON', { template: job.classified.template }); continue; }
        recorder.ingestBody({ url: job.url, classified: job.classified, body, status, headers, route: job.section ? `api:${job.section}` : 'api', via: 'api' });
        stats.stored++;
        for (const name of job.sections) {
          const section = stats.bySection[name] ??= {};
          section[job.kind] = (section[job.kind] || 0) + 1;
        }
      }
      await sleep(config.pagination.delayMs);
    }
  };
  await Promise.all(Array.from({ length: Math.min(config.api.concurrency, work.length) }, worker));
  if (fallback) return { fallback, stats };
  // Each section must bring back at least one response of every kind it had in the crawl.
  for (const name of new Set(work.flatMap(w => w.sections))) {
    const expected = new Set(work.filter(w => w.sections.includes(name)).map(w => w.kind));
    const got = stats.bySection[name] || {};
    const missing = [...expected].filter(kind => !got[kind]);
    if (missing.length) return { fallback: `seção ${name} sem ${missing.join('/')}`, stats };
  }
  return { stats };
}
