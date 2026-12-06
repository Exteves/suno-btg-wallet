---
name: rebalancear-carteira
description: Planejar aportes e revisar posições da carteira BTG à luz das metas pessoais, das carteiras recomendadas, dos relatórios e da macroeconomia da Suno. Entrevistar o usuário antes de propor uma nova ação no plano final.
---

# Rebalancear a carteira

Trabalhe na raiz deste projeto, em modo de consulta, conforme AGENTS.md e CONTEXTO.md. O resultado é uma simulação datada. Nunca envie ordens ou modifique carteira, configurações ou metas. Mantenha posições, objetivos, respostas pessoais e simulações salvas exclusivamente em privado/. Não envie esses dados a buscas, serviços ou agentes.

## Antes de tudo: atualizar os dados

A coleta da Suno não é agendada: roda no dia do rebalanceamento. Comece pedindo ao usuário que rode, num terminal, `npm run suno:atualizar` (traz tudo o que mudou desde a última coleta: relatórios, eventos de carteira, conteúdos pendentes e a posição atual de carteiras, cobertura e fundos; abre o login se a sessão tiver caído) e `npm run btg:carteira` (foto da carteira). Confira com `npm run daily:status` que a coleta de hoje terminou completa. Posições diárias da Suno de dias sem coleta não são recuperáveis: só existe a posição atual.

## Ferramentas (use-as em vez de calcular à mão)

- `npm run carteira:simular -- privado/aportes/<rodada>.json [--evidencias] [--salvar] [--json]`: orçamento, lacunas por classe, quantidades, valores, caixa restante e pesos antes/depois, em centavos e determinísticos. Desconta o débito em trânsito uma única vez, ignora créditos futuros, marca preço inferido da posição como **estimado** e título sem oferta como **condicional**, deixa ação nova **pendente** sem decisão registrada. Toda conta do plano final sai daqui; ao trocar uma candidata, rode de novo. Informe `suno_run_id` (a coleta usada) e `price_date` de cada preço. Avisos de dado velho (foto, preço, coleta parcial ou anterior, evidência antiga) precisam ser resolvidos ou declarados ao usuário antes do plano final.
- `npm run carteira:evidencia -- TICKER...`: ficha por ativo com o que o BTG observou e o que a Suno publicou (carteira, lista, viés, teto, peso, eventos, relatórios), cada fato com fonte `btg:snapshot=…`, `suno:run=…/wallet=…`, `suno:event=…` ou `suno:report=…`. Status `somente_observacao` não é recomendação; `lacuna_coleta` (coleta parcial) não é saída.
- `npm run carteira:decidir -- --rodada R --ativo X --decisao accepted|deferred|rejected|pending [--escopo round|permanent] [--alternativa Y] --motivo "palavras do usuário"` e `npm run carteira:decisoes`: registro em `privado/rebalanceamento.sqlite`. Registre só o que o usuário disse, com o alcance que ele deu ("neste aporte" = `round`; regra geral = `permanent`). Nunca registre decisão inferida.
- Depois dos aportes: `npm run btg:carteira` e `npm run carteira:conferir -- --rodada R` (sugerido × no plano × observado na custódia).

Proposta (JSON em `privado/aportes/`): `{"round": "AAAA-MM-DD", "suno_run_id": N, "cash": {"available_cents"?, "extra_debits"?: [{"description","cents"}], "reserved_cents"?}, "classes"?: {"TICKER": "classe"}, "buys": [{"instrument", "quantity" | "amount_cents", "price", "price_kind": "quote|offer|position_implied", "price_date", "price_source", "quantity_step"?, "min_amount_cents"?, "fee_cents"?, "alternative_of"?, "evidence": ["fontes"]}]}`.

## Apurar o orçamento e as lacunas

1. Abra os SQLite em modo somente leitura (em Python, URI com `mode=ro`). Identifique número, data de posição, hora da coleta e avisos da última foto em `privado/btg-carteira.sqlite`. Use `latest_positions` e `latest_classes`. Reconcilie valores brutos com o total consolidado. Distinga caixa, saldo disponível confirmado e lançamentos em trânsito. Desconte compromissos ainda não refletidos no disponível uma única vez. Créditos futuros não financiam aportes hoje.
2. Leia as metas vigentes em `privado/plano-carteira.json`. Calcule o alvo de cada classe sobre o patrimônio consolidado atual, explicitando a base. Classifique ETFs pelo que detêm e títulos por indexador, prazo e emissor. Compare alvo em reais com posição atual. Respeite caixa reservado, horizonte e limites informados. Um aporte planejado em conversa só entra como posição quando confirmado.
3. Consulte a [estratégia da Suno e roteiro de fontes](references/estrategia-suno.md). Cruze cada posição e candidata com carteira ativa, recomendação, teto válido, tese mais recente e risco que alteraria a decisão. Identifique superposições e lacunas por setor, emissor, geografia, indexador e vencimento. Compare reforçar uma posição, iniciar outra ou preservar caixa. Priorize aportes para corrigir desvios. Justifique eventual redução com a tese, o efeito na carteira e os custos.

## Entrevista quando surgir uma ação nova

Considere nova uma empresa da qual o usuário ainda não possui ações diretamente. Verifique classes de ação, units, BDRs e mudanças de ticker para explicar exposição que já exista. Quando houver mais de uma candidata, identifique cada empresa separadamente.

Antes de fechar quantidades, mostre a função da candidata, setor e riscos que ela acrescenta, sobreposições, carteira e relatório Suno com data, preço e teto disponíveis. Mostre o peso simulado na classe e no patrimônio e a melhor alternativa entre as posições atuais, incluindo o efeito de simplesmente esperar. Identifique a decisão como pendente.

Pergunte em termos concretos: “Que papel você quer que esta empresa cumpra? O risco e o acompanhamento adicional cabem na sua carteira? Para este aporte, prefere incluí-la, reforçar a alternativa existente ou adiar?” Aproveite horizonte, restrições e preferências já informados. **Aguarde a resposta explícita para cada candidata** e registre-a com `carteira:decidir`, citando as palavras do usuário. Interesse em conhecer a tese ou concordância com a análise não fecha a decisão. Enquanto aguarda, avance nas demais classes. Com recusa ou adiamento, recalcule o plano com posições aceitas ou caixa. Com aceitação, refaça pesos, quantidades e saldo. Quando todas as ações propostas já estiverem na carteira, siga diretamente ao cálculo. Examine também redundância de novos ETFs, FIIs e títulos, respeitando preferências já manifestadas.

## Fechar o plano

Para cada aporte, informe instrumento inequívoco (inclusive vencimento e cupons), função, fonte e data do preço, quantidade negociável e custo. Separe preço-teto, cotação, preço inferido da posição e preço efetivo de oferta. Verifique mercado fracionário, mínimos e lotes conforme o produto. Para títulos sem oferta atual verificada, apresente quantidade condicional e alternativa dentro do orçamento. Concilie valores em centavos, soma dos aportes, custos conhecidos, caixa residual e pesos antes/depois. Quando o caixa for insuficiente, reduza quantidades ou adie. Feche com posições a manter ou reconsiderar, motivos, acontecimentos que mudariam a tese e dados ainda pendentes. Apresente o resultado de `carteira:simular` e, para cada aporte, a ficha em três partes: **BTG observou**, **Suno publicou** (com as fontes da ficha) e **o modelo concluiu**. Salve a rodada aceita com `--salvar`. Nenhuma simulação representa ordem ou execução.
