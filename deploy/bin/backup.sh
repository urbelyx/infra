#!/bin/sh
# Копия всей базы в deploy/backups/ (сжатый формат pg_dump). Старые копии не удаляются.
. "$(dirname "$0")/lib.sh"
mkdir -p backups && chmod 700 backups
file="backups/urbelyx-$(date +%Y%m%d-%H%M%S).dump"
umask 077
dc exec -T db pg_dump -U postgres -d urbelyx -Fc > "$file"
[ -s "$file" ] || { echo "Копия пустая — что-то не так" >&2; rm -f "$file"; exit 1; }
echo "Копия базы: $file ($(du -h "$file" | cut -f1))"

# Фото задач (том photos) — рядом, тем же временем. Нет фото или ядро остановлено — без них.
pfile="${file%.dump}-photos.tar"
if dc exec -T server sh -c 'test -d /var/lib/urbelyx/photos && tar -C /var/lib/urbelyx -cf - photos' > "$pfile" 2>/dev/null && [ -s "$pfile" ]; then
  echo "Копия фото: $pfile ($(du -h "$pfile" | cut -f1))"
else
  rm -f "$pfile"
fi
