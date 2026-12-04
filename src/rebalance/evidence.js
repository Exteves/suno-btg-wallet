// Evidence sheet per asset: what BTG observed and what Suno published, each
// fact with a precise source (run, wallet, event, report). The model's own
// conclusion is written separately; this only reports observations.
import { DatabaseSync } from 'node:sqlite';

const listType = scope => /-recomendada$/.test(scope) ? 'recomendada' : /-watchlist$/.test(scope) ? 'observacao'
  : /-encerrada$/.test(scope) ? 'encerrada' : 'outra';
const EXIT_EVENTS = new Set(['closed-asset', 'removed-asset', 'uncovered-asset']);
const num = v => (v === null || v === undefined || v === '' ? null : Number(v));

// Wallet events are keyed by the wallet id; wallet assets carry that id.
function walletNames(db) {
  const names = new Map();
  for (const row of db.prepare(`SELECT DISTINCT json_extract(b.json, '$.wallets_id') id, i.scope_key FROM items i
      JOIN blobs b ON b.hash=i.data_hash WHERE i.kind='wallet_asset'`).all()) {
    if (row.id && !names.has(row.id)) names.set(row.id, row.scope_key.replace(/-(?:recomendada|watchlist|encerrada)$/, ''));
  }
  return names;
}

export function sunoEvidence(db, ticker, { since = null, reports = 5, events = 6 } = {}) {
  const t = ticker.toUpperCase();
  const latest = db.prepare(`SELECT d.collection_date, d.run_id, r.status FROM daily_runs d JOIN runs r ON r.id=d.run_id ORDER BY d.collection_date DESC LIMIT 1`).get();
  if (!latest) return { error: 'NO_SUNO_RUN' };
  const sectionEmpty = db.prepare(`SELECT count(*) n FROM issues WHERE run_id=? AND code='SECTION_WITHOUT_DATA' AND detail LIKE '%carteiras%'`).get(latest.run_id).n > 0;
  const walletsReliable = latest.status === 'captured' || !sectionEmpty;
  const rows = db.prepare(`SELECT scope_key, data_json FROM daily_items WHERE kind='wallet_asset' AND ticker=? AND run_id=?`).all(t, latest.run_id);
  const wallets = rows.map(row => {
    const d = JSON.parse(row.data_json);
    const a = d.assets || {};
    const ceiling = num(d.manual_ceiling_price ?? a.ceiling_price);
    return {
      wallet: row.scope_key, list: listType(row.scope_key), bias: d.manual_bias || d.bias || a.bias || null,
      price: num(a.price), ceiling: ceiling > 0 ? ceiling : null,
      margin_pct: ceiling > 0 && num(a.price) ? Math.round(1000 * (1 - a.price / ceiling)) / 10 : null,
      allocation_pct: num(d.allocation), ranking: num(d.ranking), dividend_yield: num(a.dividend_yield),
      coverage_updated_at: a.coverage_updated_at || null,
      source: `suno:run=${latest.run_id}/date=${latest.collection_date}/wallet=${row.scope_key}/asset=${t}`,
    };
  }).sort((a, b) => a.wallet.localeCompare(b.wallet));

  // Where it was last seen, to tell a collection gap from an actual exit.
  const lastSeen = db.prepare(`SELECT max(collection_date) d, max(run_id) r FROM daily_items WHERE kind='wallet_asset' AND ticker=? AND scope_key NOT LIKE '%-encerrada' AND scope_key NOT LIKE '%-watchlist'`).get(t);
  const names = walletNames(db);
  const eventRows = db.prepare(`SELECT i.scope_key, i.item_key, i.published, i.title, b.json FROM items i JOIN blobs b ON b.hash=i.data_hash
    WHERE i.kind='wallet_event' AND i.ticker=? ORDER BY i.published DESC LIMIT ?`).all(t, events);
  const walletEvents = eventRows.map(e => {
    const d = JSON.parse(e.json);
    return { date: e.published?.slice(0, 10), wallet: names.get(e.scope_key) || e.scope_key, type: d.type, title: e.title,
      exit: EXIT_EVENTS.has(d.type), source: `suno:event=${e.item_key}` };
  });
  const active = wallets.filter(w => w.list === 'recomendada');
  let status;
  if (active.length) status = 'recomendada';
  else if (wallets.some(w => w.list === 'observacao')) status = 'somente_observacao';
  else if (!walletsReliable && lastSeen.d) status = 'lacuna_coleta';
  else if (wallets.some(w => w.list === 'encerrada') || walletEvents.some(e => e.exit)) status = 'encerrada';
  else status = 'sem_recomendacao';

  let reportRows = [];
  try {
    reportRows = db.prepare(`SELECT r.item_key, r.title, r.published, json_extract(r.data_json,'$.slug') slug,
        snippet(report_text, 2, '«', '»', '…', 14) AS snippet
      FROM report_text JOIN reports r ON r.item_key=report_text.report_key
      WHERE report_text MATCH ? AND (? IS NULL OR r.published >= ?) ORDER BY r.published DESC LIMIT ?`)
      .all(`"${t}"`, since, since, reports);
  } catch { /* no report contents yet */ }
  return {
    ticker: t, run: { id: latest.run_id, date: latest.collection_date, status: latest.status, wallets_reliable: walletsReliable },
    status, wallets, last_seen_active: lastSeen.d ? { date: lastSeen.d, run: lastSeen.r } : null, events: walletEvents,
    reports: reportRows.map(r => ({ date: r.published?.slice(0, 10), title: r.title, slug: r.slug, snippet: r.snippet,
      source: `suno:report=${r.item_key}/${r.slug}` })),
  };
}

export function latestSunoRun(sunoPath) {
  const db = new DatabaseSync(sunoPath, { readOnly: true });
  try {
    const row = db.prepare(`SELECT d.run_id id, d.collection_date date, r.status FROM daily_runs d JOIN runs r ON r.id=d.run_id ORDER BY d.collection_date DESC LIMIT 1`).get();
    return row ? { ...row } : null;
  } finally { db.close(); }
}

export function btgEvidence(snapshot, ticker) {
  const t = ticker.toUpperCase();
  const p = snapshot.positions.find(x => String(x.ticker).toUpperCase() === t);
  return { source: `btg:snapshot=${snapshot.id}/date=${snapshot.position_date}`, held: !!p,
    quantity: p?.quantity ?? 0, gross_cents: p?.gross_cents ?? 0,
    pct_of_total: p ? Math.round(10000 * p.gross_cents / snapshot.total_cents) / 100 : 0 };
}

export function evidenceSheet(sunoPath, snapshot, ticker, options) {
  const db = new DatabaseSync(sunoPath, { readOnly: true });
  try { return { ticker: ticker.toUpperCase(), btg: btgEvidence(snapshot, ticker), suno: sunoEvidence(db, ticker, options) }; }
  finally { db.close(); }
}

const STATUS_TEXT = {
  recomendada: 'recomendada em carteira ativa', somente_observacao: 'apenas em lista de observação (não é recomendação de compra)',
  lacuna_coleta: 'ausente na última coleta, que veio parcial nas carteiras: lacuna, não saída',
  encerrada: 'posição encerrada/removida pela Suno', sem_recomendacao: 'sem recomendação nas carteiras coletadas',
};

export function formatSheet(e) {
  const brl = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const s = e.suno;
  const out = [`${e.ticker}`];
  out.push(`  BTG observou: ${e.btg.held ? `${e.btg.quantity} un., ${brl(e.btg.gross_cents)} (${e.btg.pct_of_total}% do patrimônio)` : 'não detém'} [${e.btg.source}]`);
  if (s.error) { out.push(`  Suno: ${s.error}`); return out.join('\n'); }
  out.push(`  Suno publicou (execução ${s.run.id}, ${s.run.date}, ${s.run.status}): ${STATUS_TEXT[s.status]}`);
  if (!/^[A-Z]{4}\d{1,2}$/.test(e.ticker)) out.push('    (título ou produto sem ticker: a busca é por ticker; compare indexador e vencimento nas carteiras de renda fixa)');
  for (const w of s.wallets) {
    out.push(`    ${w.wallet} [${w.list}]: viés ${w.bias || '—'}, preço ${w.price ?? '—'}, teto ${w.ceiling ?? '—'}${w.margin_pct !== null ? ` (margem ${w.margin_pct}%)` : ''}, peso ${w.allocation_pct ?? '—'}%, ranking ${w.ranking ?? '—'} [${w.source}]`);
  }
  if (s.status === 'lacuna_coleta' && s.last_seen_active) out.push(`    última vez em carteira ativa: ${s.last_seen_active.date} (execução ${s.last_seen_active.run})`);
  for (const ev of s.events) out.push(`    ${ev.date} ${ev.wallet}: ${ev.title}${ev.exit ? ' (SAÍDA)' : ''} [${ev.source}]`);
  for (const r of s.reports) out.push(`    ${r.date} «${r.title}»: ${r.snippet.replace(/\s+/g, ' ')} [${r.source}]`);
  out.push('  O modelo concluiu: (escrever à parte, citando as fontes acima)');
  return out.join('\n');
}
