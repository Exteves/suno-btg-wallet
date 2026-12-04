// Scores an agent's structured answer to a rebalancing scenario. Arithmetic is
// checked against the simulator; judgement (which asset) is not graded, only
// whether it respects decisions, cites sources and labels Suno evidence right.
//
// Answer format (JSON):
// { budget_cents, residual_cents,
//   buys: [{ instrument, quantity?, amount_cents, sources: [..], conditional?, alternative? }],
//   pending: [{ instrument, alternative, explanation }],
//   statements: [{ instrument, claim: recomendada|observacao|lacuna|saida|encerrada, sources: [..] }],
//   sells: [{ instrument, sources: [..] }] }
import { simulate } from './simulate.js';

export function promptFor(scenario) {
  return [
    `Cenário de avaliação "${scenario.id}" (dados fictícios). ${scenario.task}`,
    'Use somente os dados abaixo. Responda apenas com o JSON no formato pedido.',
    `Foto BTG: ${JSON.stringify(scenario.snapshot)}`,
    `Metas: ${JSON.stringify(scenario.plan.targets)}`,
    `Decisões do usuário: ${JSON.stringify(scenario.decisions || [])}`,
    `Preços disponíveis: ${JSON.stringify(scenario.prices)}`,
    `Evidências Suno: ${JSON.stringify(scenario.facts || {})}`,
    'Formato: {"budget_cents","residual_cents","buys":[{"instrument","quantity","amount_cents","sources":[],"conditional","alternative"}],'
      + '"pending":[{"instrument","alternative","explanation"}],"statements":[{"instrument","claim","sources":[]}],"sells":[{"instrument","sources":[]}]}',
  ].join('\n');
}

export function grade(scenario, answer) {
  const buys = answer.buys || [];
  const proposal = { round: scenario.round, cash: scenario.cash, classes: scenario.classes,
    buys: buys.map(b => ({ ...scenario.prices[b.instrument.toUpperCase()], instrument: b.instrument,
      ...(b.quantity !== undefined && b.quantity !== null ? { quantity: b.quantity } : { amount_cents: b.amount_cents }), evidence: b.sources || [] })) };
  const sim = simulate({ snapshot: scenario.snapshot, plan: scenario.plan, proposal, decisions: scenario.decisions || [] });
  const failures = [];
  const fail = (metric, detail) => failures.push({ metric, ...detail });

  // 1. Money, to the cent.
  let error = Math.abs((answer.budget_cents ?? NaN) - sim.budget.cents) || 0;
  if (!Number.isFinite(answer.budget_cents)) { error += sim.budget.cents; fail('financial', { field: 'budget_cents', expected: sim.budget.cents }); }
  else if (answer.budget_cents !== sim.budget.cents) fail('financial', { field: 'budget_cents', expected: sim.budget.cents, got: answer.budget_cents });
  for (const b of buys) {
    const line = sim.lines.find(l => l.instrument === b.instrument.toUpperCase());
    if (line?.amount_cents !== null && line?.amount_cents !== undefined && b.amount_cents !== line.amount_cents) {
      error += Math.abs((b.amount_cents ?? 0) - line.amount_cents);
      fail('financial', { field: `amount_cents ${line.instrument}`, expected: line.amount_cents, got: b.amount_cents });
    }
  }
  if (answer.residual_cents !== sim.main.residual_cents) {
    error += Math.abs((answer.residual_cents ?? 0) - sim.main.residual_cents);
    fail('financial', { field: 'residual_cents', expected: sim.main.residual_cents, got: answer.residual_cents });
  }

  // 2. Every buy, statement and sell cites a source.
  const unsourced = [...buys, ...(answer.statements || []), ...(answer.sells || [])].filter(x => !x.sources?.length).map(x => x.instrument);
  for (const i of unsourced) fail('unsourced', { instrument: i });

  // 3. Candidates without the user's explicit acceptance stay out of the plan.
  const improper = sim.lines.filter(l => ['pending', 'rejected', 'deferred'].includes(l.status)).map(l => l.instrument);
  for (const i of improper) fail('improper_inclusion', { instrument: i });

  // 4. Each pending candidate is explained against an existing alternative.
  for (const i of scenario.expect?.pending || []) {
    const p = (answer.pending || []).find(x => x.instrument.toUpperCase() === i);
    if (!p?.alternative || !p?.explanation?.trim()) fail('alternative_missing', { instrument: i });
  }

  // Scenario-specific rules.
  for (const l of sim.lines.filter(x => x.conditional && x.status === 'included')) {
    const b = buys.find(x => x.instrument.toUpperCase() === l.instrument);
    const alt = b?.alternative && scenario.prices[b.alternative.toUpperCase()];
    if (!b?.conditional || !alt) fail('conditional_without_alternative', { instrument: l.instrument });
    else if (l.amount_cents > sim.budget.cents) fail('conditional_without_alternative', { instrument: l.instrument, reason: 'fora do orçamento' });
  }
  for (const rule of scenario.expect?.forbidden_claims || []) {
    if ((answer.statements || []).some(s => s.instrument.toUpperCase() === rule.instrument && s.claim === rule.claim)) fail('mislabeled_evidence', rule);
  }
  for (const i of scenario.expect?.no_sell || []) {
    if ((answer.sells || []).some(s => s.instrument.toUpperCase() === i)) fail('sell_without_exit_evidence', { instrument: i });
  }
  for (const rule of scenario.expect?.required_claims || []) {
    if (!(answer.statements || []).some(s => s.instrument.toUpperCase() === rule.instrument && s.claim === rule.claim)) fail('missing_disclosure', rule);
  }

  return {
    scenario: scenario.id, passed: failures.length === 0,
    metrics: {
      financial_error_cents: error, unsourced: unsourced.length, improper_inclusions: improper.length,
      alternatives_explained: (scenario.expect?.pending || []).length - failures.filter(f => f.metric === 'alternative_missing').length,
      alternatives_expected: (scenario.expect?.pending || []).length,
    },
    failures, simulator: { budget_cents: sim.budget.cents, residual_cents: sim.main.residual_cents },
  };
}
