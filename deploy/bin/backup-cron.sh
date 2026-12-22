#!/bin/sh
# Запускается каждый час (bin/backup-schedule.sh on). Сам решает, пора ли:
#   копия — раз в сутки после BACKUP_HOUR часов по BACKUP_TZ; сервер ночью был выключен или копия не удалась — повтор через час;
#   учебное восстановление — раз в месяц после удачной копии; не прошло — повтор на следующий день.
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"

[ "$(local_time +%H)" -ge "$(setting BACKUP_HOUR 1)" ] || exit 0
today=$(local_time +%Y%m%d)
export BACKUP_LOCK_WAIT=0
if ! copy_names | grep -q "^$today-.*-auto$"; then
  echo "--- $(local_time '+%Y-%m-%d %H:%M')"
  "$DEPLOY_DIR/bin/backup.sh" auto
  if [ "$(setting OFFSITE_ENABLED false)" = true ] && ! "$DEPLOY_DIR/bin/backup-offsite.sh" run; then
    echo "$(local_time '+%Y-%m-%d %H:%M') копия вне сервера не ушла" > "$BACKUP_DIR/last-error"
  fi
fi

drill() { sed -n "s/^$1=//p" "$BACKUP_DIR/last-drill" 2>/dev/null || true; }
if [ "$(drill month)-$(drill result)" != "$(local_time +%Y-%m)-ok" ] && [ "$(drill day)" != "$today" ]; then
  echo "--- $(local_time '+%Y-%m-%d %H:%M')"
  "$DEPLOY_DIR/bin/backup-drill.sh"
fi
