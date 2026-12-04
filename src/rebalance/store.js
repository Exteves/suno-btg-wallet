// privado/rebalanceamento.sqlite: the user's decisions about candidates and
// the simulated rounds, so they survive across conversations and models.
// Plus read-only loaders for the BTG snapshot and the allocation plan.
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { privateDirectory } from '../privacy.js';
import { toCents } from './simulate.js';

export const DECISIONS = ['accepted', 'deferred', 'rejected', 'pending'];
export const SCOPES = ['round', 'permanent'];

export class RebalanceStore {
  constructor(path) {
    if (path !== ':memory:') privateDirectory(dirname(path));
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        id INTEGER PRIMARY KEY, at TEXT NOT NULL, round TEXT NOT NULL, instrument TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('accepted','deferred','rejected','pending')),
        scope TEXT NOT NULL CHECK (scope IN ('round','permanent')),
        alternative TEXT, reason TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rounds (
        round TEXT NOT NULL, saved_at TEXT NOT NULL, snapshot_id INTEGER NOT NULL, suno_run_id INTEGER,
        input_hash TEXT NOT NULL, result_json TEXT NOT NULL, PRIMARY KEY (round, input_hash)
      );
    `);
  }

  // reason: the user's own words. Decisions are never inferred by the agent.
  decide({ round, instrument, decision, scope = 'round', alternative = null, reason, at = new Date().toISOString() }) {
    if (!DECISIONS.includes(decision) || !SCOPES.includes(scope) || !round || !instrument || !reason?.trim()) throw new Error('DECISION_INVALID');
    this.db.prepare('INSERT INTO decisions (at, round, instrument, decision, scope, alternative, reason) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(at, round, instrument.toUpperCase(), decision, scope, alternative?.toUpperCase() || null, reason.trim());
  }

  decisions() { return this.db.prepare('SELECT at, round, instrument, decision, scope, alternative, reason FROM decisions ORDER BY id').all().map(r => ({ ...r })); }

  saveRound(result) {
    this.db.prepare('INSERT OR REPLACE INTO rounds VALUES (?, ?, ?, ?, ?, ?)')
      .run(result.round, new Date().toISOString(), result.snapshot.id, result.suno_run_id, result.input_hash, JSON.stringify(result));
  }

  latestRound(round) {
    const row = this.db.prepare('SELECT result_json FROM rounds WHERE round=? ORDER BY saved_at DESC LIMIT 1').get(round);
    return row ? JSON.parse(row.result_json) : null;
  }

  close() { this.db.close(); }
}

// A BTG snapshot from privado/btg-carteira.sqlite (latest when id is null).
export function loadSnapshot(path, id = null) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const snap = db.prepare(`SELECT id, captured_at, position_date, total_value FROM snapshots ${id ? 'WHERE id=?' : 'ORDER BY id DESC LIMIT 1'}`).get(...(id ? [id] : []));
    if (!snap) throw new Error('SNAPSHOT_NOT_FOUND');
    const classes = Object.fromEntries(db.prepare('SELECT class_id, value FROM class_totals WHERE snapshot_id=?').all(snap.id).map(c => [c.class_id, toCents(c.value || 0)]));
    const positions = db.prepare('SELECT class_id, category, ticker, quantity, gross_value FROM positions WHERE snapshot_id=?').all(snap.id)
      .map(p => ({ class_id: p.class_id, category: p.category, ticker: p.ticker, quantity: p.quantity, gross_cents: toCents(p.gross_value || 0) }));
    return { id: snap.id, captured_at: snap.captured_at, position_date: snap.position_date, total_cents: toCents(snap.total_value), classes, positions };
  } finally { db.close(); }
}

export function loadPlan(path) {
  const plan = JSON.parse(readFileSync(path, 'utf8'));
  return { targets: plan.targets.map(t => ({ asset_class: t.asset_class, weight_basis_points: t.weight_basis_points })), source_note: plan.source_note };
}

// What happened after a saved round: suggested → in the plan → seen in custody.
export function reconcile(result, later) {
  const beforeSnap = result.snapshot.id;
  const after = new Map(later.positions.map(p => [String(p.ticker).toUpperCase(), p]));
  return result.lines.filter(l => ['included', 'pending'].includes(l.status)).map(line => {
    const was = line.held_before || { quantity: 0, gross_cents: 0 };
    const now = after.get(line.instrument);
    const delta = (now?.quantity || 0) - (was.quantity || 0);
    let observed = 'não observado';
    if (line.quantity && delta >= line.quantity - 1e-9) observed = 'observado';
    else if (delta > 1e-9) observed = 'parcial';
    return { instrument: line.instrument, suggested: true, in_plan: line.status === 'included', planned_quantity: line.quantity,
      quantity_before: was.quantity || 0, quantity_now: now?.quantity || 0, observed, snapshots: [beforeSnap, later.id] };
  });
}
