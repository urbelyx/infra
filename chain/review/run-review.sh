#!/bin/sh
# Постоянные тесты по трём ревью (scenarios.mjs). DATABASE_URL — пустая проверочная база, CHAIN_SRC — папка, где лежит server.
set -eu
node "$(dirname "$0")/review.mjs"
