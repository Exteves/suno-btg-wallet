// Rebalancing harness for the agent. Read-only on the BTG and Suno databases;
// writes only privado/rebalanceamento.sqlite (decisions and saved rounds).
//   simular  <proposta.json> [--salvar] [--json] [--evidencias]
//   evidencia <TICKER...> [--json]
//   decidir  --rodada R --ativo X --decisao accepted|deferred|rejected|pending
//            [--escopo round|permanent] [--alternativa Y] --motivo "palavras do usuário"
//   decisoes
//   conferir --rodada R   (plano salvo × foto BTG mais recente)
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { privatePath } from '../privacy.js';
import { loadDailyConfig } from '../suno-kb/config.js';
import { simulate, formatSimulation } from './simulate.js';
import { RebalanceStore, loadSnapshot, loadPlan, reconcile } from './store.js';
import { evidenceSheet, formatSheet, latestSunoRun } from './evidence.js';

process.umask(0o077);
const PATHS = { btg: 'privado/btg-carteira.sqlite', suno: 'privado/suno-conhecimento.sqlite', plan: 'privado/plano-carteira.json',
  store: 'privado/rebalanceamento.sqlite' };
const [command, ...rest] = process.argv.slice(2);
const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
  salvar: { type: 'boolean' }, json: { type: 'boolean' }, evidencias: { type: 'boolean' },
  rodada: { type: 'string' }, ativo: { type: 'string' }, decisao: { type: 'string' }, escopo: { type: 'string', default: 'round' },
  alternativa: { type: 'string' }, motivo: { type: 'string' }, foto: { type: 'string' }, plano: { type: 'string' },
} });

const store = new RebalanceStore(privatePath(PATHS.store));
try {
  const config = await loadDailyConfig('suno-daily.config.json').catch(() => ({}));
  const since = config.reportsSince || null;
  if (command === 'simular') {
    if (!positionals[0]) throw new Error('Informe o arquivo da proposta (em privado/).');
    const proposal = JSON.parse(readFileSync(privatePath(positionals[0]), 'utf8'));
    const snapshot = loadSnapshot(privatePath(PATHS.btg), values.foto ? Number(values.foto) : proposal.snapshot_id ?? null);
    const plan = loadPlan(privatePath(values.plano || proposal.plan || PATHS.plan));
    const context = { as_of: proposal.as_of || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()),
      suno: { latest: latestSunoRun(privatePath(PATHS.suno)) } };
    const result = simulate({ snapshot, plan, proposal, decisions: store.decisions(), context });
    if (values.salvar) store.saveRound(result);
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(formatSimulation(result));
      if (values.evidencias) for (const l of result.lines) console.log(`\n${formatSheet(evidenceSheet(privatePath(PATHS.suno), snapshot, l.instrument, { since }))}`);
      if (values.salvar) console.log(`\nRodada ${result.round} salva [${result.input_hash}].`);
    }
    // 2 = needs attention before buying (money, prices, classes or stale data).
    process.exitCode = result.issues.some(i => /INSUFFICIENT|PRICE|QUANTITY|LOT|UNCLASSIFIED|STALE|OUTDATED|PARTIAL|UNSPECIFIED/.test(i.code)) ? 2 : 0;
  } else if (command === 'evidencia') {
    const snapshot = loadSnapshot(privatePath(PATHS.btg));
    const sheets = positionals.map(t => evidenceSheet(privatePath(PATHS.suno), snapshot, t, { since }));
    console.log(values.json ? JSON.stringify(sheets, null, 2) : sheets.map(formatSheet).join('\n\n'));
  } else if (command === 'decidir') {
    store.decide({ round: values.rodada, instrument: values.ativo || '', decision: values.decisao, scope: values.escopo,
      alternative: values.alternativa, reason: values.motivo });
    console.log(`Decisão registrada: ${values.ativo} → ${values.decisao} (${values.escopo === 'permanent' ? 'permanente' : `rodada ${values.rodada}`}).`);
  } else if (command === 'decisoes') {
    const rows = store.decisions();
    if (!rows.length) console.log('Nenhuma decisão registrada.');
    for (const d of rows) console.log(`${d.at.slice(0, 10)}  rodada ${d.round}  ${d.instrument.padEnd(8)} ${d.decision.padEnd(9)} ${d.scope === 'permanent' ? 'permanente' : 'só esta rodada'}${d.alternative ? `  alt. ${d.alternative}` : ''}  “${d.reason}”`);
  } else if (command === 'conferir') {
    const saved = store.latestRound(values.rodada);
    if (!saved) throw new Error(`Rodada ${values.rodada} não foi salva (use simular --salvar).`);
    const later = loadSnapshot(privatePath(PATHS.btg));
    if (later.id === saved.snapshot.id) console.log('A foto BTG mais recente é a mesma da simulação: rode npm run btg:carteira depois dos aportes.');
    const rows = reconcile(saved, later);
    for (const r of rows) console.log(`${r.instrument.padEnd(34)} ${r.in_plan ? 'no plano ' : 'pendente '} planejado ${String(r.planned_quantity ?? '—').padStart(8)}  antes ${String(r.quantity_before).padStart(8)}  agora ${String(r.quantity_now).padStart(8)}  → ${r.observed}`);
    if (values.json) console.log(JSON.stringify(rows, null, 2));
  } else {
    console.log('Uso: npm run carteira:simular -- privado/aportes/<proposta>.json [--salvar] [--evidencias] [--json]');
    console.log('     npm run carteira:evidencia -- TICKER [TICKER...]');
    console.log('     npm run carteira:decidir -- --rodada R --ativo X --decisao accepted|deferred|rejected|pending [--escopo round|permanent] [--alternativa Y] --motivo "..."');
    console.log('     npm run carteira:decisoes | npm run carteira:conferir -- --rodada R');
    process.exitCode = command ? 1 : 0;
  }
} catch (error) {
  console.error(error.message === 'DECISION_INVALID' ? 'Decisão inválida: rodada, ativo, decisao (accepted|deferred|rejected|pending), escopo (round|permanent) e motivo são obrigatórios.' : error.message);
  process.exitCode = 1;
} finally { store.close(); }
