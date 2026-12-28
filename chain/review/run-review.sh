#!/bin/sh
# Постоянные тесты по сценариям независимых ревью: run-review.sh core|bot|panel|app. CHAIN_SRC — папка, где лежат server, bot, web, android.
# Ядру нужна DATABASE_URL (пустая проверочная база), приложению — Android SDK (ANDROID_HOME) и Java 17.
set -eu
node "$(dirname "$0")/review.mjs" "${1:?укажите часть: core, bot, panel или app}"
