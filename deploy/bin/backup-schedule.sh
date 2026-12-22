#!/bin/sh
# Расписание копий в cron текущей учётки (sudo не нужен). Чужие строки cron не меняются.
#   bin/backup-schedule.sh on | off | show
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"
mark="# urbelyx-backup"
command -v crontab >/dev/null || fail "на сервере нет cron (crontab)"

err=$(mktemp); trap 'rm -f "${err:?}"' EXIT
# «Нет расписания» — нормально; любая другая ошибка чтения — стоп, иначе затрём чужие строки.
if ! current=$(crontab -l 2>"$err"); then
  grep -qi 'no crontab' "$err" || fail "не удалось прочитать cron: $(cat "$err")"
  current=
fi
others=$(printf '%s\n' "$current" | grep -vF "$mark" || true)

case "${1:-show}" in
  on)
    mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
    { [ -z "$others" ] || printf '%s\n' "$others"
      echo "7 * * * * PATH=/usr/local/bin:/usr/bin:/bin '$DEPLOY_DIR/bin/backup-cron.sh' >> '$BACKUP_DIR/backup.log' 2>&1 $mark"; } | crontab -
    echo "Копии по расписанию включены: каждый день после $(setting BACKUP_HOUR 1):00 ($BACKUP_TZ), учебное восстановление раз в месяц. Журнал: $BACKUP_DIR/backup.log" ;;
  off) printf '%s\n' "$others" | crontab -; echo "Копии по расписанию выключены" ;;
  show) printf '%s\n' "$current" | grep -F "$mark" || echo "Копии по расписанию не включены" ;;
  *) echo "Использование: bin/backup-schedule.sh on | off | show" >&2; exit 2 ;;
esac
