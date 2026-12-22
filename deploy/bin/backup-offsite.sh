#!/bin/sh
# Вторая копия вне сервера (restic): шифруется здесь, до отправки. ПО УМОЛЧАНИЮ ВЫКЛЮЧЕНА, данные никуда не уходят.
#   bin/backup-offsite.sh check           — что настроено, ничего не отправляя
#   bin/backup-offsite.sh run             — отправить копии и фото, убрать старые, проверить хранилище
#   bin/backup-offsite.sh fetch <папка>   — забрать последнюю копию из хранилища в пустую папку
# В .env: OFFSITE_ENABLED=true, OFFSITE_REPO (s3:https://<адрес>/<корзина> или /путь к подключённому диску),
# OFFSITE_KEY_ID и OFFSITE_KEY_SECRET (для s3), OFFSITE_PASSWORD_FILE — файл с паролем шифрования (chmod 600).
# В копиях персональные данные жителей: включать только по решению владельца, хранилище — в России.
. "$(dirname "$0")/lib.sh"
. "$DEPLOY_DIR/bin/backup-lib.sh"

repo=$(env_get OFFSITE_REPO)
password=$(setting OFFSITE_PASSWORD_FILE "$DEPLOY_DIR/secrets/offsite-password")
case "$password" in /*) ;; *) password="$DEPLOY_DIR/$password" ;; esac
image=$(setting RESTIC_IMAGE restic/restic:0.18.1)

# restic <папка сервера:куда> <команда…>
restic() {
  mount=$1; shift
  case "$repo" in /*) set -- -v "$repo:$repo" "$image" "$@" ;; *) set -- "$image" "$@" ;; esac
  RESTIC_REPOSITORY=$repo AWS_ACCESS_KEY_ID=$(env_get OFFSITE_KEY_ID) AWS_SECRET_ACCESS_KEY=$(env_get OFFSITE_KEY_SECRET) \
    docker run --rm --hostname urbelyx --user "$(id -u):$(id -g)" -e RESTIC_REPOSITORY -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
    -e RESTIC_PASSWORD_FILE=/run/offsite-password -v "$password:/run/offsite-password:ro" -v "$mount" "$@" --no-cache --quiet
}

ready() {
  [ "$(setting OFFSITE_ENABLED false)" = true ] || fail "копия вне сервера выключена (OFFSITE_ENABLED)"
  [ -n "$repo" ] || fail "в .env не задан OFFSITE_REPO"
  [ -s "$password" ] || fail "нет файла с паролем шифрования: $password"
}

case "${1:-check}" in
  check)
    echo "Включена: $(setting OFFSITE_ENABLED false)"
    if [ -n "$repo" ]; then echo "Место: задано"; else echo "Место: не выбрано"; fi
    if [ -s "$password" ]; then echo "Пароль шифрования: есть"; else echo "Пароль шифрования: нет"; fi ;;
  run)
    ready
    trap drop_lock EXIT
    trap 'exit 130' INT TERM
    take_lock
    data="$BACKUP_DIR:/data:ro"
    # Код 10 — хранилища ещё нет: создать. Любая другая ошибка (сеть, пароль) — стоп.
    code=0; restic "$data" cat config >/dev/null || code=$?
    case $code in 0) ;; 10) restic "$data" init ;; *) fail "хранилище недоступно (код $code)" ;; esac
    restic "$data" backup --tag urbelyx --exclude /data/.lock --exclude '/data/*.log' /data
    restic "$data" forget --tag urbelyx --group-by tags --keep-daily "$(setting BACKUP_KEEP_DAYS 14)" \
      --keep-weekly "$(setting BACKUP_KEEP_WEEKS 8)" --keep-monthly "$(setting BACKUP_KEEP_MONTHS 6)" --prune
    restic "$data" check
    local_time '+%Y-%m-%d %H:%M' > "$BACKUP_DIR/last-offsite"
    echo "Копия вне сервера обновлена и проверена" ;;
  fetch)
    ready
    to=${2:?укажите пустую папку}
    mkdir -p "$to"; to=$(cd "$to" && pwd)
    [ -z "$(ls -A "$to")" ] || fail "папка $to не пустая"
    restic "$to:/out" restore latest:/data --tag urbelyx --target /out
    echo "Копии лежат в $to: укажите BACKUP_DIR=$to в .env, дальше bin/restore.sh" ;;
  *) echo "Использование: bin/backup-offsite.sh check | run | fetch <папка>" >&2; exit 2 ;;
esac
