#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
action="${1:-check}"
case "$action" in check|register|commands|remove|request-links) ;; *) echo 'check | register | commands | remove | request-links'; exit 1;; esac
read -r -s -p 'Токен Telegram-бота (ввод скрыт): ' BOT_TOKEN; echo
export BOT_TOKEN
if [[ "$action" == register ]]; then
  read -r -s -p 'WEBHOOK_SECRET из Cloudflare (ввод скрыт): ' WEBHOOK_SECRET; echo
  export WEBHOOK_SECRET
  echo 'Перед регистрацией остановите старый bot.py, отключите Guard Bot и проверьте общую модерацию.'
elif [[ "$action" == request-links ]]; then
  read -r -s -p 'Точная ссылка Главная: ' TRUSTED_MAIN_LINK; echo
  read -r -s -p 'Точная ссылка Модалка: ' TRUSTED_MODAL_LINK; echo
  export TRUSTED_MAIN_LINK TRUSTED_MODAL_LINK
  echo 'Будут изменены две существующие ссылки: заявки включатся. Возможен частичный результат.'
fi
if [[ "$action" != check ]]; then
  read -r -p "Подтвердите действие $action (YES): " CONFIRM_CHANGE
  export CONFIRM_CHANGE
fi
node scripts/telegram.mjs "$action"
