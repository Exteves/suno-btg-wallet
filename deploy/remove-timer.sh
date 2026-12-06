#!/bin/sh
# Desliga a coleta agendada da Suno e os alertas (coleta passa a ser sob
# demanda: npm run suno:atualizar). Os arquivos das units ficam; para religar:
# npm run schedule:install [-- HH:MM]
set -eu
systemctl --user disable --now suno-daily.timer suno-alerta.timer 2>/dev/null || true
systemctl --user list-timers 'suno-*' --all --no-pager || true
