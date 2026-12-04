// Run by suno-alerta.timer a few times a day: repeats a Windows notification
// while the Suno login is expired or about to expire, or the data is late.
// A notification that fails (WSL interop down) is simply tried again next time.
import { writeFileSync } from 'node:fs';
import { privatePath } from './privacy.js';
import { readHealth, alertFor } from './suno-kb/health.js';
import { readSessionMeta } from './suno-kb/session-meta.js';
import { notifyWindows } from './windows-notify.js';

process.umask(0o077);
let health = null;
try { health = readHealth(privatePath('privado/suno-conhecimento.sqlite')); } catch { /* alert from the session alone */ }
const meta = readSessionMeta(privatePath('privado/auth/suno.session.meta.json'));
const alert = alertFor(health, meta);
if (alert) {
  const delivered = await notifyWindows(alert.title, alert.message);
  writeFileSync(privatePath('privado/run/alerta-suno.json'), JSON.stringify({ at: new Date().toISOString(), ...alert, delivered }), { mode: 0o600 });
  console.log(`${alert.title}: ${alert.message}${delivered ? '' : ' (notificação do Windows não entregue; nova tentativa no próximo horário)'}`);
} else console.log('Suno: login e coleta em dia.');
