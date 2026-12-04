// Deterministic contribution simulation: same snapshot, plan, proposal and
// decisions → same budget, amounts and weights, whatever model calls it.
// Money is integer cents. Read-only: it never sends or records an order.
import { createHash } from 'node:crypto';
import { allocate } from '../allocation.js';

export const PLAN_CLASSES = ['fixed_income', 'real_estate_funds', 'international_equities', 'brazilian_equities'];
export const CLASS_LABEL = { fixed_income: 'Renda fixa', real_estate_funds: 'FIIs', international_equities: 'Internacional',
  brazilian_equities: 'Ações BR', cash: 'Caixa', unclassified: 'Sem classe' };

// ETFs and BDRs are classified by what they hold, not by where they trade.
export const ETF_CLASSES = {
  IVVB11: 'international_equities', SPXI11: 'international_equities', NASD11: 'international_equities', WRLD11: 'international_equities',
  ACWI11: 'international_equities', EURP11: 'international_equities', BIVB39: 'international_equities', BVOO39: 'international_equities',
  BOVA11: 'brazilian_equities', BOVV11: 'brazilian_equities', SMAL11: 'brazilian_equities', DIVO11: 'brazilian_equities',
  IMAB11: 'fixed_income', B5P211: 'fixed_income', IRFM11: 'fixed_income', LFTS11: 'fixed_income',
};
const FIXED_INCOME_CATEGORIES = /^(?:CDB|LCA|LCI|LC|CRI|CRA|DEB[EÊ]NTURE|TESOURO DIRETO|T[IÍ]TULO P[UÚ]BLICO|RENDA_FIXA|COMPROMISSADA)/i;

export const toCents = value => Math.round(Number(value) * 100);
const brl = cents => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function classify({ instrument, category, classId }, overrides = {}) {
  const key = String(instrument || '').toUpperCase();
  if (overrides[key]) return overrides[key];
  if (ETF_CLASSES[key]) return ETF_CLASSES[key];
  if (classId === 'RF' || FIXED_INCOME_CATEGORIES.test(category || '')) return 'fixed_income';
  if (category === 'fii') return 'real_estate_funds';
  if (category === 'acao') return 'brazilian_equities';
  if (category === 'bdr') return 'international_equities';
  // Ticker shape only where it is unambiguous (…11 can be a FII, an ETF or a unit).
  if (!category && /^[A-Z]{4}[3-8]$/.test(key)) return 'brazilian_equities';
  if (!category && /^[A-Z]{4}3[2-5]$/.test(key)) return 'international_equities';
  return 'unclassified';
}

// Spendable cash today. A negative "valores em trânsito" is a debit the
// account balance does not reflect yet: subtracted once. A positive one is a
// future credit and funds nothing today. A balance confirmed by the user
// (available_cents) already reflects transit, so transit is not subtracted again.
export function budgetOf(snapshot, cash = {}) {
  const account = snapshot.classes.CC ?? 0;
  const transit = snapshot.classes.VT ?? 0;
  const extra = (cash.extra_debits || []).reduce((sum, d) => sum + d.cents, 0);
  const reserved = cash.reserved_cents || 0;
  const lines = [];
  let available;
  if (Number.isSafeInteger(cash.available_cents)) {
    available = cash.available_cents;
    lines.push({ label: 'Disponível confirmado (já reflete o trânsito)', cents: available });
  } else {
    available = account + Math.min(transit, 0);
    lines.push({ label: 'Conta investimento', cents: account });
    if (transit < 0) lines.push({ label: 'Débito em trânsito (descontado uma vez)', cents: transit });
    if (transit > 0) lines.push({ label: 'Crédito em trânsito (não financia hoje)', cents: 0, note: transit });
  }
  for (const debit of cash.extra_debits || []) lines.push({ label: `Compromisso: ${debit.description}`, cents: -debit.cents });
  if (reserved) lines.push({ label: 'Caixa reservado', cents: -reserved });
  return { cents: available - extra - reserved, lines, transit_cents: transit, account_cents: account };
}

function decisionFor(instrument, decisions, round) {
  const mine = decisions.filter(d => d.instrument === instrument && (d.scope === 'permanent' || d.round === round));
  return mine.at(-1) || null; // decisions are in chronological order
}

const issue = (list, code, detail) => list.push({ code, ...detail });

function priceFor(buy, held, issues) {
  if (buy.price_kind === 'ceiling') { issue(issues, 'PRICE_IS_CEILING', { instrument: buy.instrument }); return null; }
  if (buy.price_kind === 'position_implied' || (buy.price === undefined && held)) {
    if (!held?.quantity) { issue(issues, 'PRICE_MISSING', { instrument: buy.instrument }); return null; }
    return { value: held.gross_cents / 100 / held.quantity, kind: 'position_implied', estimated: true,
      source: `btg:snapshot=${held.snapshot_id} (valor/quantidade da posição)` };
  }
  if (!(Number(buy.price) > 0)) { issue(issues, 'PRICE_MISSING', { instrument: buy.instrument }); return null; }
  return { value: Number(buy.price), kind: buy.price_kind || 'quote', estimated: false,
    source: buy.price_source || null, date: buy.price_date || null };
}

function weights(byClass, base) {
  return Object.fromEntries(Object.entries(byClass).map(([k, v]) => [k, { cents: v, pct: base ? Math.round(10000 * v / base) / 100 : 0 }]));
}

const dayDiff = (later, earlier) => Math.round((Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`)) / 86400000);

// Data freshness: an old BTG photo, a price from another day, or a Suno thesis
// older than the collection in use make the plan mix moments. Only checked
// when the caller passes context (the CLI always does).
export const FRESHNESS = { snapshotDays: 3, sunoDays: 2 };
function freshness(context, snapshot, proposal, issues) {
  if (!context?.as_of) return;
  const asOf = context.as_of;
  const age = dayDiff(asOf, snapshot.position_date);
  if (age > FRESHNESS.snapshotDays) issue(issues, 'SNAPSHOT_STALE', { days: age, position_date: snapshot.position_date });
  for (const buy of proposal.buys || []) {
    if (buy.price_kind === 'position_implied' || buy.price_kind === 'ceiling') continue;
    if (!buy.price_date) issue(issues, 'PRICE_UNDATED', { instrument: String(buy.instrument).toUpperCase() });
    else if (buy.price_date < asOf) issue(issues, 'PRICE_STALE', { instrument: String(buy.instrument).toUpperCase(), price_date: buy.price_date, days: dayDiff(asOf, buy.price_date) });
  }
  const latest = context.suno?.latest;
  if (!latest) return;
  if (dayDiff(asOf, latest.date) > FRESHNESS.sunoDays) issue(issues, 'SUNO_DATA_STALE', { date: latest.date, days: dayDiff(asOf, latest.date) });
  if (latest.status === 'partial') issue(issues, 'SUNO_RUN_PARTIAL', { run: latest.id, date: latest.date });
  if (proposal.suno_run_id === undefined || proposal.suno_run_id === null) issue(issues, 'SUNO_RUN_UNSPECIFIED', { latest: latest.id });
  else if (proposal.suno_run_id !== latest.id) issue(issues, 'SUNO_RUN_OUTDATED', { used: proposal.suno_run_id, latest: latest.id });
  for (const buy of proposal.buys || []) {
    const runs = (buy.evidence || []).map(e => /suno:run=(\d+)/.exec(e)?.[1]).filter(Boolean).map(Number);
    const old = runs.filter(r => r < latest.id);
    if (old.length) issue(issues, 'EVIDENCE_OUTDATED', { instrument: String(buy.instrument).toUpperCase(), runs: old, latest: latest.id });
  }
}

export function simulate({ snapshot, plan, proposal, decisions = [], context = null }) {
  const issues = [];
  freshness(context, snapshot, proposal, issues);
  const round = proposal.round || snapshot.position_date;
  const overrides = Object.fromEntries(Object.entries(proposal.classes || {}).map(([k, v]) => [k.toUpperCase(), v]));
  const budget = budgetOf(snapshot, proposal.cash);

  const current = Object.fromEntries([...PLAN_CLASSES, 'unclassified'].map(k => [k, 0]));
  const held = new Map();
  for (const p of snapshot.positions) {
    const cls = classify({ instrument: p.ticker, category: p.category, classId: p.class_id }, overrides);
    current[cls] += p.gross_cents;
    held.set(String(p.ticker).toUpperCase(), { ...p, asset_class: cls, snapshot_id: snapshot.id });
  }
  if (current.unclassified) issue(issues, 'UNCLASSIFIED_POSITIONS', { cents: current.unclassified });
  const cashNow = snapshot.total_cents - Object.values(current).reduce((a, b) => a + b, 0);
  const base = snapshot.total_cents;
  const targets = Object.fromEntries(allocate({ name: 'simulação', currency: 'BRL', capital_cents: base, source_note: '',
    targets: plan.targets }).targets.map(t => [t.asset_class, t.amount_cents]));

  const lines = [];
  for (const buy of proposal.buys || []) {
    const key = String(buy.instrument).toUpperCase();
    const position = held.get(key);
    const assetClass = buy.asset_class || position?.asset_class || classify({ instrument: key, category: buy.category }, overrides);
    if (assetClass === 'unclassified') issue(issues, 'UNCLASSIFIED_BUY', { instrument: key });
    const isNew = !position && ['brazilian_equities', 'real_estate_funds', 'international_equities'].includes(assetClass) && !buy.alternative_of;
    const decision = decisionFor(key, decisions, round);
    let status = 'included';
    if (buy.alternative_of) status = 'alternative';
    else if (decision?.decision === 'rejected' || decision?.decision === 'deferred') status = decision.decision;
    else if (isNew && decision?.decision !== 'accepted') status = 'pending';
    const price = priceFor(buy, position, issues);
    let amount = null;
    let quantity = buy.quantity ?? null;
    if (price) {
      if (quantity !== null) amount = Math.round(quantity * price.value * 100);
      else if (Number.isSafeInteger(buy.amount_cents)) { amount = buy.amount_cents; quantity = Math.round(amount / 100 / price.value * 1e4) / 1e4; }
      else issue(issues, 'QUANTITY_MISSING', { instrument: key });
    }
    const step = buy.quantity_step ?? (assetClass === 'fixed_income' ? null : 1);
    if (step && quantity !== null && Math.abs(quantity / step - Math.round(quantity / step)) > 1e-9) issue(issues, 'LOT_VIOLATION', { instrument: key, quantity, step });
    if (buy.min_amount_cents && amount !== null && amount < buy.min_amount_cents) issue(issues, 'BELOW_MINIMUM', { instrument: key, amount, min: buy.min_amount_cents });
    const conditional = !!(price?.estimated && assetClass === 'fixed_income') || !!buy.conditional;
    lines.push({ instrument: key, asset_class: assetClass, is_new: isNew, status, conditional,
      decision: decision ? { decision: decision.decision, scope: decision.scope, reason: decision.reason, at: decision.at } : null,
      quantity, price: price?.value ?? null, price_kind: price?.kind ?? null, price_estimated: !!price?.estimated,
      price_source: price?.source ?? null, price_date: price?.date ?? null,
      held_before: position ? { quantity: position.quantity, gross_cents: position.gross_cents } : null,
      amount_cents: amount, fee_cents: buy.fee_cents ?? 0, alternative_of: buy.alternative_of ? String(buy.alternative_of).toUpperCase() : null,
      evidence: buy.evidence || [] });
  }

  const scenario = include => {
    const chosen = lines.filter(l => include(l) && l.amount_cents !== null);
    const spent = chosen.reduce((s, l) => s + l.amount_cents + l.fee_cents, 0);
    const after = { ...current };
    for (const l of chosen) after[l.asset_class] = (after[l.asset_class] || 0) + l.amount_cents;
    const cashAfter = cashNow - spent;
    return {
      instruments: chosen.map(l => l.instrument), spent_cents: spent, residual_cents: budget.cents - spent,
      weights_after: weights({ ...after, cash: cashAfter }, base),
      gaps_after: Object.fromEntries(PLAN_CLASSES.map(k => [k, targets[k] - after[k]])),
    };
  };
  const main = scenario(l => l.status === 'included');
  const withPending = lines.some(l => l.status === 'pending') ? scenario(l => ['included', 'pending'].includes(l.status)) : null;
  if (main.residual_cents < 0) issue(issues, 'INSUFFICIENT_CASH', { short_cents: -main.residual_cents });
  if (withPending && withPending.residual_cents < 0) issue(issues, 'INSUFFICIENT_CASH_WITH_PENDING', { short_cents: -withPending.residual_cents });
  for (const l of lines.filter(x => x.conditional && x.status === 'included')) {
    const alt = lines.find(a => a.alternative_of === l.instrument);
    if (!alt) issue(issues, 'CONDITIONAL_WITHOUT_ALTERNATIVE', { instrument: l.instrument });
    else if (alt.amount_cents !== null && main.residual_cents + l.amount_cents - alt.amount_cents < 0) issue(issues, 'ALTERNATIVE_OVER_BUDGET', { instrument: alt.instrument });
  }
  for (const l of lines.filter(x => x.status === 'included' && !x.evidence.length)) issue(issues, 'NO_EVIDENCE', { instrument: l.instrument });

  const input = { snapshot: { id: snapshot.id, total_cents: snapshot.total_cents }, plan: plan.targets, proposal, decisions, context };
  return {
    round, as_of: context?.as_of ?? null, snapshot: { id: snapshot.id, position_date: snapshot.position_date, captured_at: snapshot.captured_at },
    suno_run_id: proposal.suno_run_id ?? null,
    input_hash: createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 16),
    budget, base_cents: base,
    classes: PLAN_CLASSES.map(k => ({ asset_class: k, target_cents: targets[k], current_cents: current[k], gap_cents: targets[k] - current[k] })),
    weights_before: weights({ ...current, cash: cashNow }, base),
    lines, main, with_pending: withPending, issues,
  };
}

const ISSUE_TEXT = {
  INSUFFICIENT_CASH: i => `caixa insuficiente: faltam ${brl(i.short_cents)}`,
  INSUFFICIENT_CASH_WITH_PENDING: i => `com as pendentes faltariam ${brl(i.short_cents)}`,
  CONDITIONAL_WITHOUT_ALTERNATIVE: i => `${i.instrument}: preço estimado, sem oferta confirmada e sem alternativa dentro do orçamento`,
  ALTERNATIVE_OVER_BUDGET: i => `alternativa ${i.instrument} não cabe no orçamento`,
  NO_EVIDENCE: i => `${i.instrument}: aporte sem fonte registrada`,
  PRICE_IS_CEILING: i => `${i.instrument}: preço-teto não é preço de compra`,
  PRICE_MISSING: i => `${i.instrument}: sem preço`, QUANTITY_MISSING: i => `${i.instrument}: sem quantidade ou valor`,
  LOT_VIOLATION: i => `${i.instrument}: quantidade ${i.quantity} fora do lote (${i.step})`,
  BELOW_MINIMUM: i => `${i.instrument}: abaixo do mínimo (${brl(i.min)})`,
  SNAPSHOT_STALE: i => `foto BTG de ${i.position_date} (${i.days} dias): rode npm run btg:carteira antes de decidir`,
  PRICE_UNDATED: i => `${i.instrument}: preço sem data`,
  PRICE_STALE: i => `${i.instrument}: preço de ${i.price_date} (${i.days} dia(s) atrás), confira a cotação de hoje`,
  SUNO_DATA_STALE: i => `última coleta Suno é de ${i.date} (${i.days} dias)`,
  SUNO_RUN_PARTIAL: i => `coleta Suno ${i.run} (${i.date}) veio parcial: confira se o ativo está na seção coletada`,
  SUNO_RUN_UNSPECIFIED: i => `proposta sem suno_run_id (a mais recente é ${i.latest})`,
  SUNO_RUN_OUTDATED: i => `proposta usa a coleta Suno ${i.used}; a mais recente é ${i.latest}`,
  EVIDENCE_OUTDATED: i => `${i.instrument}: evidência de coleta(s) ${i.runs.join(', ')}, anterior(es) à ${i.latest}; refaça com carteira:evidencia`,
  UNCLASSIFIED_BUY: i => `${i.instrument}: informe asset_class (…11 pode ser FII, ETF ou unit)`,
  UNCLASSIFIED_POSITIONS: i => `posições sem classe do plano: ${brl(i.cents)} (informe "classes" na proposta)`,
};
const STATUS = { included: 'no plano', pending: 'PENDENTE (decisão do usuário)', rejected: 'recusada', deferred: 'adiada', alternative: 'alternativa' };

export function formatSimulation(r) {
  const out = [];
  out.push(`Simulação ${r.round}${r.as_of ? ` em ${r.as_of}` : ''} — foto BTG #${r.snapshot.id} (${r.snapshot.position_date})${r.suno_run_id ? `, Suno execução ${r.suno_run_id}` : ''} [${r.input_hash}]`);
  out.push('\nOrçamento');
  for (const l of r.budget.lines) out.push(`  ${l.label.padEnd(48)} ${brl(l.cents).padStart(14)}${l.note ? ` (${brl(l.note)} ignorado)` : ''}`);
  out.push(`  ${'Disponível para aportes'.padEnd(48)} ${brl(r.budget.cents).padStart(14)}`);
  out.push(`\nClasses (base: patrimônio consolidado ${brl(r.base_cents)})`);
  for (const c of r.classes) {
    const after = r.main.weights_after[c.asset_class];
    out.push(`  ${CLASS_LABEL[c.asset_class].padEnd(14)} atual ${brl(c.current_cents).padStart(14)} ${String(r.weights_before[c.asset_class].pct).padStart(6)}%  meta ${brl(c.target_cents).padStart(14)}  lacuna ${brl(c.gap_cents).padStart(13)}  depois ${String(after.pct).padStart(6)}%`);
  }
  out.push(`  ${'Caixa'.padEnd(14)} atual ${String(r.weights_before.cash.pct).padStart(21)}%${' '.repeat(45)}depois ${String(r.main.weights_after.cash.pct).padStart(6)}%`);
  out.push('\nAportes');
  for (const l of r.lines) {
    const price = l.price === null ? '—' : `${l.price.toLocaleString('pt-BR', { maximumFractionDigits: 6 })}${l.price_estimated ? ' (ESTIMADO)' : ''}`;
    out.push(`  ${l.instrument.padEnd(34)} qtd ${String(l.quantity ?? '—').padStart(8)} × ${price.padEnd(22)} ${l.amount_cents === null ? '—'.padStart(14) : brl(l.amount_cents).padStart(14)}  ${STATUS[l.status]}${l.conditional ? ', condicional' : ''}${l.is_new ? ', ação nova' : ''}${l.alternative_of ? ` de ${l.alternative_of}` : ''}`);
  }
  out.push(`\n  Total no plano ${brl(r.main.spent_cents)} · caixa restante ${brl(r.main.residual_cents)}`);
  if (r.with_pending) out.push(`  Com pendentes ${brl(r.with_pending.spent_cents)} · caixa restante ${brl(r.with_pending.residual_cents)}`);
  for (const i of r.issues) out.push(`⚠ ${ISSUE_TEXT[i.code]?.(i) || i.code}`);
  out.push('\nSimulação, não ordem: confira cotação, oferta e saldo no BTG antes de comprar.');
  return out.join('\n');
}
