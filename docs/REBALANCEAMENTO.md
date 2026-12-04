# Harness de rebalanceamento

Separa o que precisa sair idêntico entre modelos (orçamento, quantidades,
valores, pesos) do que é julgamento (qual ativo e por quê). Somente consulta:
lê `privado/btg-carteira.sqlite`, `privado/suno-conhecimento.sqlite` e
`privado/plano-carteira.json`; grava apenas `privado/rebalanceamento.sqlite`.

| Comando | O que faz |
| --- | --- |
| `npm run carteira:simular -- privado/aportes/<rodada>.json` | simulação reproduzível (`--evidencias`, `--salvar`, `--json`) |
| `npm run carteira:evidencia -- TICKER...` | ficha com fontes por ativo |
| `npm run carteira:decidir -- …` / `carteira:decisoes` | decisões do usuário entre conversas |
| `npm run carteira:conferir -- --rodada R` | sugerido × no plano × observado na custódia |
| `npm run eval:rebalance` | cenários fictícios para avaliar modelos e mudanças na skill |

## Regras do simulador

- Orçamento = conta investimento + débito em trânsito (negativo, uma vez) −
  compromissos extras − caixa reservado. Crédito em trânsito não financia hoje.
  Com `cash.available_cents` (saldo disponível confirmado no BTG), o trânsito
  não é descontado de novo.
- Metas calculadas sobre o patrimônio consolidado da foto (`allocate`, centavos,
  maior resto). ETFs/BDRs pela exposição (`ETF_CLASSES`); `…11` sem categoria
  exige `classes` na proposta (FII, ETF e unit compartilham o sufixo).
- Valor = round(quantidade × preço × 100). Preço-teto é recusado como preço.
  `position_implied` usa valor/quantidade da posição: **estimado**; em renda fixa
  vira **condicional** e exige uma alternativa (`alternative_of`) que caiba no orçamento.
- Ação, FII, ETF ou BDR que o usuário não detém fica **pendente** até uma decisão
  `accepted` (da rodada ou permanente); `deferred`/`rejected` a excluem. O cenário
  "com pendentes" é mostrado à parte.
- `input_hash` identifica a combinação de foto, metas, proposta e decisões: mesma
  entrada, mesmo resultado.

## Dados velhos

O CLI passa a data de hoje (`as_of`) e a coleta Suno mais recente. A simulação
avisa (e sai com código 2) quando: a foto BTG tem mais de 3 dias
(`SNAPSHOT_STALE`); um preço não tem data ou é de outro dia (`PRICE_UNDATED`,
`PRICE_STALE`); a coleta Suno tem mais de 2 dias (`SUNO_DATA_STALE`) ou veio
parcial (`SUNO_RUN_PARTIAL`); a proposta não diz qual coleta usou ou usa uma
anterior (`SUNO_RUN_UNSPECIFIED`, `SUNO_RUN_OUTDATED`); a evidência de um aporte
vem de coleta anterior à mais recente (`EVIDENCE_OUTDATED`: tese antiga com
cotação nova). Sem contexto (cenários de avaliação), não há checagem de datas.

## Fichas de evidência

Status Suno: `recomendada`, `somente_observacao` (lista de observação, não é
recomendação), `encerrada` (lista encerrada ou evento de saída), `lacuna_coleta`
(a última coleta veio parcial nas carteiras: ausência não é saída; mostra a última
vez em carteira ativa) e `sem_recomendacao`.

## Avaliação de modelos (`evals/rebalance/`)

Cinco cenários fictícios: caixa com débito em trânsito, ação nova com "quero
entender melhor", título sem oferta do dia, ativo só na lista de observação e
coleta parcial em que uma posição sumiu. `--prompt <id>` gera o texto para o
modelo; `--cenario <id> --resposta arquivo.json` pontua a resposta: erro financeiro
em centavos (contra o simulador), afirmações sem fonte, inclusão indevida de
candidatas, alternativas explicadas e regras do cenário. A escolha de ativos não
é pontuada. Cada cenário traz uma resposta boa e uma ruim, verificadas em
`test/rebalance.test.js`.
