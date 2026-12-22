#!/bin/sh
# Срок хранения копий. Запускается сам после удачной копии; посмотреть заранее — bin/backup-prune.sh --dry-run
# auto: последняя копия за каждый из BACKUP_KEEP_DAYS дней, BACKUP_KEEP_WEEKS недель, BACKUP_KEEP_MONTHS месяцев.
# update: последние BACKUP_KEEP_UPDATES. manual и старые файлы backups/urbelyx-*.dump не удаляются никогда.
# Фото со склада уходит, только когда его нет ни на сервере, ни в одной оставшейся копии.
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"
dry=; [ "${1:-}" != --dry-run ] || dry=1

work=$(mktemp -d)
trap 'rm -rf "${work:?}"; drop_lock' EXIT
trap 'exit 130' INT TERM
take_lock

copy_names | while read -r n; do
  echo "$n $(info_get "$n" kind) $(info_get "$n" day) $(info_get "$n" week) $(info_get "$n" month)"
done | awk -v days="$(setting BACKUP_KEEP_DAYS 14)" -v weeks="$(setting BACKUP_KEEP_WEEKS 8)" \
  -v months="$(setting BACKUP_KEEP_MONTHS 6)" -v updates="$(setting BACKUP_KEEP_UPDATES 10)" '
  NF != 5 { next }                      # не поняли, что за копия, — не трогаем
  $2 == "update" { if (++u > updates && u > 1) print $1; next }
  $2 != "auto" { next }
  {
    keep = !a++                         # самая свежая остаётся при любых настройках
    if (!($3 in d)) { d[$3]; if (++nd <= days) keep = 1 }
    if (!($4 in w)) { w[$4]; if (++nw <= weeks) keep = 1 }
    if (!($5 in m)) { m[$5]; if (++nm <= months) keep = 1 }
    if (!keep) print $1
  }' > "$work/old"

while read -r n; do
  if [ -n "$dry" ]; then echo "удалится: $n"; else rm -rf "${COPIES:?}/${n:?}"; echo "Удалена старая копия $n"; fi
done < "$work/old"
[ -z "$dry" ] || exit 0

if has_volume photos; then
  live_photos "$work/live" || fail "не прочитан список фото, склад не чистим"
  copy_names | while read -r n; do cut -d' ' -f3- "$COPIES/$n/photos.sha256"; done | sort -u - "$work/live" > "$work/keep"
  stored_photos | comm -23 - "$work/keep" > "$work/gone"
  while read -r f; do rm -f "${PHOTO_STORE:?}/${f:?}"; done < "$work/gone"
  [ ! -s "$work/gone" ] || echo "Со склада убрано фото, которых больше нет ни в одной копии: $(wc -l < "$work/gone" | tr -d ' ')"
fi
