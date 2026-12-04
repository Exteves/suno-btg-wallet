// npm run eval:rebalance -- --listar
// npm run eval:rebalance -- --prompt <cenario>          (texto para o modelo)
// npm run eval:rebalance -- --cenario <id> --resposta <arquivo.json>
// Scenarios are fictitious (evals/rebalance/*.json): no personal data.
import { parseArgs } from 'node:util';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { grade, promptFor } from './eval.js';

const DIR = 'evals/rebalance';
const load = id => JSON.parse(readFileSync(join(DIR, `${id}.json`), 'utf8'));
const { values } = parseArgs({ options: { listar: { type: 'boolean' }, prompt: { type: 'string' }, cenario: { type: 'string' }, resposta: { type: 'string' } } });

if (values.prompt) console.log(promptFor(load(values.prompt)));
else if (values.cenario && values.resposta) {
  const result = grade(load(values.cenario), JSON.parse(readFileSync(values.resposta, 'utf8')));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.passed ? 0 : 2;
} else {
  for (const file of readdirSync(DIR).filter(f => f.endsWith('.json') && !f.includes('.resposta')).sort()) {
    const s = JSON.parse(readFileSync(join(DIR, file), 'utf8'));
    console.log(`${s.id.padEnd(24)} ${s.title}`);
  }
}
