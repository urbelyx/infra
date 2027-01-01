#!/bin/sh
# Что запущено, отвечает ли ядро и как быстро, хватает ли диска, в порядке ли копии.
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"
dc ps
echo "Образ: $(env_get SERVER_IMAGE)"
last=$(copy_names | head -1)
if [ -z "$last" ]; then
  echo "Копии: ВНИМАНИЕ — ещё ни одной"
else
  hours=$((($(date +%s) - $(info_get "$last" epoch)) / 3600))
  echo "Копии: последняя $last ($hours ч назад), всего $(copy_names | wc -l | tr -d ' '), место $(human_kb "$(du -sk "$BACKUP_DIR" | cut -f1)")"
  [ "$hours" -lt 27 ] || echo "  ВНИМАНИЕ: последней копии больше суток"
  [ "$(info_get "$last" photos_missing)" = 0 ] || echo "  ВНИМАНИЕ: в базе есть фото без файлов: $(info_get "$last" photos_missing)"
fi
[ ! -f "$BACKUP_DIR/last-error" ] || echo "  ВНИМАНИЕ: $(cat "$BACKUP_DIR/last-error")"
if [ -f "$BACKUP_DIR/last-drill" ]; then
  echo "Учебное восстановление: $(sed -n 's/^day=//p' "$BACKUP_DIR/last-drill"), $(sed -n 's/^result=//p' "$BACKUP_DIR/last-drill" | sed 's/ok/прошло/; s/fail/НЕ ПРОШЛО/')"
else
  echo "Учебное восстановление: ещё не было"
fi
if command -v crontab >/dev/null && crontab -l 2>/dev/null | grep -q '# urbelyx-backup'; then
  echo "Расписание копий: включено"
else
  echo "Расписание копий: ВЫКЛЮЧЕНО (bin/backup-schedule.sh on)"
fi
if [ -d "$BACKUP_DIR" ]; then
  free=$(free_kb "$BACKUP_DIR")
  echo "Свободно на диске: $(human_kb "$free")"
  [ "$free" -ge $((MIN_FREE_GB * 2 * 1048576)) ] || echo "  ВНИМАНИЕ: место кончается, копии скоро остановятся"
fi
# Диск, на котором лежат база, фото и журналы: кончится он — остановится всё.
root=$(docker info -f '{{.DockerRootDir}}')
used=$(df -Pk "$root" 2>/dev/null | awk 'NR==2 {print $5 + 0}')
if [ -n "$used" ]; then
  echo "Диск платформы: занят на $used %, свободно $(human_kb "$(free_kb "$root")")"
  [ "$used" -lt 85 ] || echo "  ВНИМАНИЕ: место на диске платформы кончается"
else
  echo "Диск платформы: нет данных ($root не читается)"
fi
# Ядро пишет этот отчёт раз в пять минут (src/http/traffic.ts).
report=$(dc logs --no-log-prefix --since 11m server 2>/dev/null | grep '^Запросы за ' | tail -1) || true
echo "${report:-Запросы: отчёта ещё нет (ядро запущено недавно или прежней версии)}"
wait_health
