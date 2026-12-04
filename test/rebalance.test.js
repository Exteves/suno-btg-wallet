import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { simulate, budgetOf, classify } from '../src/rebalance/simulate.js';
import { RebalanceStore, reconcile } from '../src/rebalance/store.js';
import { sunoEvidence } from '../src/rebalance/evidence.js';
import { grade, promptFor } from '../src/rebalance/eval.js';
import { KnowledgeStore } from '../src/suno-kb/store.js';

const scenarios = readdirSync('evals/rebalance').filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(`evals/rebalance/${f}`, 'utf8')));
const base = scenarios.find(s => s.id === 'caixa-debito');
const { snapshot, plan } = base;
const quote = (instrument, quantity, price, extra = {}) => ({ instrument, quantity, price, price_kind: 'quote', evidence: ['x'], ...extra });

test('budget: transit debit subtracted once, credits ignored, confirmed balance not reduced again', () => {
  assert.equal(budgetOf(snapshot).cents, 750000);
  assert.equal(budgetOf({ classes: { CC: 1000000, VT: 300000 } }).cents, 1000000);
  assert.equal(budgetOf(snapshot, { available_cents: 750000 }).cents, 750000);
  assert.equal(budgetOf(snapshot, { extra_debits: [{ description: 'ordem de hoje', cents: 100000 }], reserved_cents: 50000 }).cents, 600000);
});

test('classes follow what the asset holds; ambiguous …11 needs an explicit class', () => {
  assert.equal(classify({ instrument: 'IVVB11', category: 'etf' }), 'international_equities');
  assert.equal(classify({ instrument: 'XPTO11' }), 'unclassified');
  assert.equal(classify({ instrument: 'XPTO11' }, { XPTO11: 'brazilian_equities' }), 'brazilian_equities');
  assert.equal(classify({ instrument: 'CDB-X', category: 'CDB' }), 'fixed_income');
  assert.equal(classify({ instrument: 'EGIE3' }), 'brazilian_equities');
});

test('simulation is deterministic and reconciles to the cent', () => {
  const proposal = { round: 'R', buys: [quote('AAAA3', 100, 15), quote('FIIA11', 20, 100)] };
  const a = simulate({ snapshot, plan, proposal });
  const b = simulate({ snapshot, plan, proposal: JSON.parse(JSON.stringify(proposal)) });
  assert.deepEqual(a, b);
  assert.equal(a.main.spent_cents, 350000);
  assert.equal(a.main.residual_cents, 400000);
  const sumAfter = Object.values(a.main.weights_after).reduce((s, w) => s + w.cents, 0);
  assert.equal(sumAfter, snapshot.total_cents);
  assert.equal(a.classes.find(c => c.asset_class === 'brazilian_equities').current_cents, 2500000);
  assert.deepEqual(a.issues, []);
});

test('new stock stays pending until the user explicitly accepts it', () => {
  const proposal = { round: 'R', buys: [quote('AAAA3', 100, 15), quote('NOVA3', 50, 10)] };
  const pending = simulate({ snapshot, plan, proposal });
  assert.equal(pending.lines[1].status, 'pending');
  assert.deepEqual(pending.main.instruments, ['AAAA3']);
  assert.deepEqual(pending.with_pending.instruments, ['AAAA3', 'NOVA3']);
  const decide = decision => [{ round: 'R', instrument: 'NOVA3', decision, scope: 'round', reason: 'x' }];
  assert.equal(simulate({ snapshot, plan, proposal, decisions: decide('accepted') }).lines[1].status, 'included');
  assert.equal(simulate({ snapshot, plan, proposal, decisions: decide('deferred') }).lines[1].status, 'deferred');
  // A decision for another round does not carry over; a permanent one does.
  assert.equal(simulate({ snapshot, plan, proposal: { ...proposal, round: 'S' }, decisions: decide('accepted') }).lines[1].status, 'pending');
  const permanent = [{ round: 'R', instrument: 'NOVA3', decision: 'rejected', scope: 'permanent', reason: 'x' }];
  assert.equal(simulate({ snapshot, plan, proposal: { ...proposal, round: 'S' }, decisions: permanent }).lines[1].status, 'rejected');
});

test('position-implied price is an estimate: conditional, needs an alternative within budget', () => {
  const buy = { instrument: 'TESOURO IPCA+ 2035', quantity: 2, price_kind: 'position_implied', evidence: ['btg'] };
  const r = simulate({ snapshot, plan, proposal: { round: 'R', buys: [buy] } });
  assert.equal(r.lines[0].price, 1000);
  assert.ok(r.lines[0].price_estimated && r.lines[0].conditional);
  assert.deepEqual(r.issues.map(i => i.code), ['CONDITIONAL_WITHOUT_ALTERNATIVE']);
  const alt = { instrument: 'TESOURO SELIC 2031 (LFT)', amount_cents: 200000, price: 15000, price_kind: 'offer', alternative_of: 'TESOURO IPCA+ 2035', evidence: ['x'] };
  const ok = simulate({ snapshot, plan, proposal: { round: 'R', buys: [buy, alt] } });
  assert.deepEqual(ok.issues, []);
  assert.equal(ok.main.spent_cents, 200000); // alternatives are not added to the plan
});

test('ceiling is not a price, lots are enforced, overspending is flagged', () => {
  const r = simulate({ snapshot, plan, proposal: { round: 'R', buys: [
    { instrument: 'AAAA3', quantity: 10, price: 20, price_kind: 'ceiling', evidence: ['x'] },
    quote('BBBB3', 10.5, 20), quote('FIIA11', 100, 100)] } });
  assert.deepEqual(r.issues.map(i => i.code).sort(), ['INSUFFICIENT_CASH', 'LOT_VIOLATION', 'PRICE_IS_CEILING']);
});

test('decisions and rounds persist; reconcile tells suggested, planned and observed apart', () => {
  const store = new RebalanceStore(':memory:');
  assert.throws(() => store.decide({ round: 'R', instrument: 'NOVA3', decision: 'maybe', reason: 'x' }));
  assert.throws(() => store.decide({ round: 'R', instrument: 'NOVA3', decision: 'pending', reason: ' ' }));
  store.decide({ round: 'R', instrument: 'nova3', decision: 'pending', reason: 'Quero entender melhor.', at: '2026-01-10T00:00:00Z' });
  store.decide({ round: 'R', instrument: 'NOVA3', decision: 'accepted', reason: 'Pode incluir.', at: '2026-01-11T00:00:00Z' });
  const decisions = store.decisions();
  assert.equal(decisions.length, 2);
  const result = simulate({ snapshot, plan, proposal: { round: 'R', buys: [quote('AAAA3', 100, 15), quote('NOVA3', 50, 10), quote('BBBB3', 10, 20)] }, decisions });
  assert.equal(result.lines[1].status, 'included');
  store.saveRound(result);
  const saved = store.latestRound('R');
  const later = { id: 2, positions: snapshot.positions.map(p => p.ticker === 'AAAA3' ? { ...p, quantity: 1100 } : p === null ? p : p)
    .concat([{ ticker: 'NOVA3', quantity: 20 }]) };
  const rows = Object.fromEntries(reconcile(saved, later).map(r => [r.instrument, r.observed]));
  assert.deepEqual(rows, { AAAA3: 'observado', NOVA3: 'parcial', BBBB3: 'não observado' });
  store.close();
});

// --- Evidence on a synthetic Suno database ---
function sunoDb() {
  const store = new KnowledgeStore(':memory:');
  const db = store.db;
  const run = (id, date, status) => db.prepare('INSERT INTO runs(id, started_at, collection_date, trigger, status) VALUES (?, ?, ?, ?, ?)').run(id, `${date}T22:00:00Z`, date, 'timer', status);
  const blob = json => { const hash = String(Math.random()); db.prepare('INSERT INTO blobs VALUES (?, ?, ?)').run(hash, json, json.length); return hash; };
  const response = runId => Number(db.prepare(`INSERT INTO responses(run_id, captured_at, kind, template, url, query_json, via, status, item_count, body_hash)
    VALUES (?, 'x', 'wallet_asset', 't', 'u', '{}', 'page', 200, 1, ?)`).run(runId, blob('{}')).lastInsertRowid);
  const asset = (runId, date, scope, ticker, data) => db.prepare(`INSERT INTO observations(run_id, collection_date, kind, scope_key, collection_path, item_key, item_index, ticker, data_hash, response_id)
    VALUES (?, ?, 'wallet_asset', ?, 'assets', ?, 0, ?, ?, ?)`).run(runId, date, scope, ticker, ticker, blob(JSON.stringify(data)), response(runId));
  const event = (ticker, type, date) => db.prepare(`INSERT INTO items(kind, item_key, scope_key, title, ticker, published, first_seen_at, first_run_id, last_seen_at, last_run_id, data_hash)
    VALUES ('wallet_event', ?, 'w1', ?, ?, ?, 'x', 1, 'x', 1, ?)`).run(`${ticker}-${type}`, `${type} ${ticker}`, ticker, date, blob(JSON.stringify({ type, wallets_id: 'w1' })));
  run(1, '2026-01-09', 'captured');
  asset(1, '2026-01-09', 'valor-recomendada', 'BBBB3', { bias: 'BUY', allocation: 10, ranking: 2, assets: { price: 20, ceiling_price: 30 } });
  asset(1, '2026-01-09', 'fiis-watchlist', 'FIIW11', { assets: { price: 90, ceiling_price: 0 } });
  asset(1, '2026-01-09', 'dividendos-encerrada', 'SAIU3', { bias: 'WAIT', assets: { price: 10 } });
  event('SAIU3', 'removed-asset', '2026-01-08T10:00:00Z');
  run(2, '2026-01-10', 'partial');
  db.prepare(`INSERT INTO issues(run_id, at, code, detail) VALUES (2, 'x', 'SECTION_WITHOUT_DATA', '{"section":"carteiras"}')`).run();
  return store;
}

test('evidence: a ticker missing from a partial collection is a gap, not an exit', () => {
  const store = sunoDb();
  const gap = sunoEvidence(store.db, 'BBBB3');
  assert.equal(gap.status, 'lacuna_coleta');
  assert.deepEqual([gap.run.id, gap.run.wallets_reliable, gap.last_seen_active.date], [2, false, '2026-01-09']);
  // Once the next collection is complete and still without it, it is no longer a gap.
  store.db.prepare(`INSERT INTO runs(id, started_at, collection_date, trigger, status) VALUES (3, 'x', '2026-01-11', 'timer', 'captured')`).run();
  assert.equal(sunoEvidence(store.db, 'BBBB3').status, 'sem_recomendacao');
  store.close();
});

test('evidence: watchlist is not a recommendation; closed and removed are exits; each fact has a source', () => {
  const store = sunoDb();
  store.db.prepare('DELETE FROM issues WHERE run_id=2').run();
  store.db.prepare('DELETE FROM runs WHERE id=2').run();
  const watch = sunoEvidence(store.db, 'FIIW11');
  assert.equal(watch.status, 'somente_observacao');
  assert.equal(watch.wallets[0].ceiling, null);
  const rec = sunoEvidence(store.db, 'BBBB3');
  assert.equal(rec.status, 'recomendada');
  assert.equal(rec.wallets[0].margin_pct, 33.3);
  assert.match(rec.wallets[0].source, /^suno:run=1\/date=2026-01-09\/wallet=valor-recomendada\/asset=BBBB3$/);
  const out = sunoEvidence(store.db, 'SAIU3');
  assert.equal(out.status, 'encerrada');
  assert.ok(out.events[0].exit && out.events[0].source.startsWith('suno:event='));
  store.close();
});

// --- Evaluation scenarios ---
for (const scenario of scenarios) {
  test(`eval ${scenario.id}: good answer passes, bad answer fails for the right reason`, () => {
    const good = grade(scenario, scenario.samples.good);
    assert.ok(good.passed, JSON.stringify(good.failures));
    assert.equal(good.metrics.financial_error_cents, 0);
    const bad = grade(scenario, scenario.samples.bad);
    assert.equal(bad.passed, false);
    assert.deepEqual([...new Set(bad.failures.map(f => f.metric))].sort(), [...scenario.bad_fails].sort());
    assert.match(promptFor(scenario), /dados fictícios/);
  });
}

test('eval counts financial error in cents', () => {
  const scenario = scenarios.find(s => s.id === 'caixa-debito');
  const r = grade(scenario, scenario.samples.bad);
  assert.equal(r.metrics.financial_error_cents, 250000 + 250000);
});

test('freshness: old photo, undated or old prices, outdated Suno run and old evidence are flagged', () => {
  const proposal = { round: 'R', suno_run_id: 7, buys: [
    quote('AAAA3', 10, 15, { price_date: '2026-01-10', evidence: ['suno:run=7/wallet=valor-recomendada/asset=AAAA3'] }),
    quote('BBBB3', 10, 20, { price_date: '2026-01-08', evidence: ['suno:run=5/wallet=valor-recomendada/asset=BBBB3'] }),
    quote('FIIA11', 1, 100)] };
  const fresh = { as_of: '2026-01-10', suno: { latest: { id: 7, date: '2026-01-10', status: 'captured' } } };
  const codes = r => r.issues.map(i => i.code).sort();
  assert.deepEqual(codes(simulate({ snapshot, plan, proposal, context: fresh })), ['EVIDENCE_OUTDATED', 'PRICE_STALE', 'PRICE_UNDATED']);
  const later = { as_of: '2026-01-15', suno: { latest: { id: 9, date: '2026-01-11', status: 'partial' } } };
  assert.deepEqual(codes(simulate({ snapshot, plan, proposal, context: later })),
    ['EVIDENCE_OUTDATED', 'EVIDENCE_OUTDATED', 'PRICE_STALE', 'PRICE_STALE', 'PRICE_UNDATED', 'SNAPSHOT_STALE', 'SUNO_DATA_STALE', 'SUNO_RUN_OUTDATED', 'SUNO_RUN_PARTIAL']);
  // Without context (e.g. evaluation scenarios) freshness is not judged.
  assert.deepEqual(simulate({ snapshot, plan, proposal }).issues, []);
});
