# Образ прогона: ядро и бот берутся из уже собранных проверяемых образов, поверх — сценарии из chain/.
# Основа — образ базы: в нём есть psql, а node копируется готовым. Поэтому сборка ничего не скачивает из сети.
# Собирать не на сервере, а там, где собираются образы: bin/trial-build.sh.
ARG SERVER_IMAGE
ARG BOT_IMAGE
FROM ${SERVER_IMAGE} AS server
FROM ${BOT_IMAGE} AS bot
FROM postgres:16-alpine
COPY --from=server /usr/local/bin/node /usr/local/bin/node
COPY --from=server /app /src/server
COPY --from=bot /app /src/bot
COPY chain /chain
COPY --from=cert . /photo-cert
COPY deploy/trial/play.sh /play.sh
RUN mkdir /reports && chown 1000:1000 /reports
ENV CHAIN_SRC=/src PHOTO_CERT_DIR=/photo-cert NODE_ENV=production
USER 1000:1000
ENTRYPOINT []
CMD ["/bin/sh", "/play.sh"]
