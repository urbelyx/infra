#!/bin/sh
# Внутри контейнера прогона: рабочий день и нагрузка по очереди, каждая часть на своей пустой базе. Отчёты — в /reports.
set -u
admin=postgres://postgres:trial-only-not-secret@db:5432
failed=0
part() { # имя, команда…
  name=$1; shift
  psql "$admin/postgres" -qXc "drop database if exists $name with (force)" -c "create database $name" || return 1
  echo "— $name"
  if DATABASE_URL="$admin/$name" DAY_REPORT="/reports/$name" LOAD_REPORT="/reports/$name.json" "$@" > "/reports/$name.log" 2>&1; then
    echo "ок: $name"
  else
    echo "НЕ ПРОШЛО: $name"; tail -15 "/reports/$name.log"; failed=1
  fi
  psql "$admin/postgres" -qXc "drop database if exists $name with (force)"
}
for mode in $TRIAL_DAYS; do part "day_$mode" /chain/day/run-day.sh "$mode"; done
for n in $TRIAL_LOADS; do part "load_$n" /chain/load/run-load.sh "$n" polling; done
[ $failed = 0 ] && echo passed > /reports/result || echo failed > /reports/result
exit $failed
