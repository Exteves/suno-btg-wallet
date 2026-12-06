// `npm run daily:status`: last collections, report-content backlog, schedule
// and saved session, in one screen. Read-only.
import { execFileSync } from 'node:child_process';
import { existsSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { privatePath } from './privacy.js';
import { readHealth, alertFor } from './suno-kb/health.js';
import { readSessionMeta } from './suno-kb/session-meta.js';
import { readFileSync } from 'node:fs';
import { loadDailyConfig } from './suno-kb/config.js';

const fmt = at => at ? new Date(at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
const mb = bytes => `${(bytes / 1048576).toFixed(0)} MB`;
const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim(); } catch { return null; } };
const statusLabel = { captured: 'completa', partial: 'parcial', failed: 'falhou', login_required: 'login necessário', running: 'em andamento',
  content_ok: 'conteúdo ok', content_partial: 'conteúdo parcial' };

const config = await loadDailyConfig('suno-daily.config.json');
const health = readHealth(privatePath('privado/suno-conhecimento.sqlite'), { since: config.reportsSince });
if (!health.exists) { console.log('Base ainda não criada: rode "npm run daily".'); process.exit(0); }

console.log('Coletas recentes');
for (const r of health.recent) {
  const minutes = r.finished_at ? Math.round((new Date(r.finished_at) - new Date(r.started_at)) / 60000) : null;
  console.log(`  #${r.id}  ${fmt(r.started_at).padEnd(20)} ${r.trigger.padEnd(7)} ${(statusLabel[r.status] || r.status).padEnd(17)}${minutes === null ? '' : `${minutes} min`}`);
}
const hours = Math.round(health.hoursSinceData);
const age = hours >= 48 ? `há ${Math.floor(hours / 24)} dias` : `há ${hours}h`;
console.log(`\nÚltima coleta com dados: ${fmt(health.lastData)} (${age}). Sob demanda: "npm run suno:atualizar" no dia do rebalanceamento.`);
if (health.missingDates.length) console.log(`Dias sem coleta (últimos 14): ${health.missingDates.map(d => d.slice(8, 10) + '/' + d.slice(5, 7)).join(', ')}`);
console.log(`Base: ${health.totals.reports} relatórios; no último dia, ${health.totals.wallet_positions} posições de carteira, `
  + `${health.totals.coverage_daily} ativos na cobertura, ${health.totals.funds_daily} fundos. SQLite ${mb(health.dbBytes)}.`);

if (health.content) {
  const c = health.content;
  const order = ['ok', 'pendente', 'error', 'unavailable', 'no_access', 'unsupported'];
  const names = { ok: 'baixados', pendente: 'pendentes', error: 'com erro', unavailable: 'indisponíveis', no_access: 'sem acesso', unsupported: 'formato sem conteúdo' };
  const parts = order.filter(k => c[k]).map(k => `${c[k]} ${names[k]}`);
  const pdfDir = privatePath(config.content.pdfDir);
  const pdfBytes = existsSync(pdfDir) ? readdirSync(pdfDir).reduce((sum, f) => sum + statSync(join(pdfDir, f)).size, 0) : 0;
  console.log(`Conteúdo dos relatórios${config.reportsSince ? ` (pendentes só a partir de ${config.reportsSince})` : ''}: ${parts.join(', ')}. PDFs ${mb(pdfBytes)}.`);
  if (c.pendente > config.content.maxPerRun) console.log(`  Carga inicial: "npm run daily:conteudo" baixa os pendentes de uma vez (senão, ${config.content.maxPerRun} por dia).`);
}

const prop = name => run('systemctl', ['--user', 'show', 'suno-daily.timer', '-p', name, '--value']);
const [active, next] = [prop('ActiveState'), prop('NextElapseUSecRealtime')];
const scheduled = active === 'active';
console.log(`\nAgendamento: ${scheduled ? `coleta diária ativa, próxima ${next || '—'}` : 'desligado (coleta sob demanda)'}`);
const task = scheduled ? run('/mnt/c/Windows/System32/schtasks.exe', ['/Query', '/TN', 'Suno - manter WSL ativo']) : null;
if (scheduled) console.log(`Tarefa do Windows que mantém o WSL ativo: ${task ? 'instalada' : 'não encontrada — rode "npm run schedule:windows"'}`);

const vaultPath = privatePath('privado/auth/suno.session.enc.json');
const meta = readSessionMeta(privatePath('privado/auth/suno.session.meta.json'));
if (!existsSync(vaultPath)) console.log('Sessão Suno: nenhuma salva — rode "npm run suno:login" num terminal.');
else if (meta?.login_expires_at) {
  const hours = (new Date(meta.login_expires_at) - Date.now()) / 3600000;
  console.log(`Sessão Suno: login expira em ${fmt(meta.login_expires_at)} (${hours <= 0 ? 'EXPIRADO' : hours < 48 ? `faltam ${Math.round(hours)}h — renove com "npm run suno:login"` : `${Math.floor(hours / 24)} dias`}). `
    + 'São 7 dias a partir do login; a coleta diária não estende.');
} else console.log(`Sessão Suno: salva em ${fmt(statSync(vaultPath).mtime)}; data de expiração do login desconhecida até a próxima coleta.`);
// Late data is expected when collecting on demand; only the schedule alerts on it.
const alert = scheduled ? alertFor(health, meta) : null;
if (alert) console.log(`⚠ ${alert.title}: ${alert.message}`);
try {
  const last = JSON.parse(readFileSync(privatePath('privado/run/alerta-suno.json'), 'utf8'));
  if (scheduled) console.log(`Último alerta: ${fmt(last.at)} "${last.title}"${last.delivered ? '' : ' — NÃO entregue no Windows (nova tentativa no próximo horário)'}`);
} catch { /* no alert yet */ }
