// Поддельный склад снимков MAX. Бот берёт фото только по https с обычным именем сайта и проверяет сертификат, поэтому
// здесь свой сертификат и подсказка адреса (photo-dns.mjs). Сам бот не меняется, наружу ничего не уходит.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';

export const PHOTO_NAME = 'photo.max-proverka.example';

/** pictures — { имя: байты }. Возвращает адрес снимка и окружение, с которым надо запускать бота. */
export function startPhotoHost({ port, host = '127.0.0.1', dir, pictures }) {
  // В образе прогона пара уже лежит готовой (bin/trial-build.sh): там нет программы openssl.
  const from = process.env.PHOTO_CERT_DIR ?? dir;
  const key = join(from, 'photo-key.pem');
  const cert = join(from, 'photo-cert.pem');
  if (!existsSync(cert)) execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${PHOTO_NAME}`,
    '-addext', `subjectAltName=DNS:${PHOTO_NAME}`, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  let given = 0;
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const body = pictures[req.url.slice(1)];
    if (!body) return res.writeHead(404).end();
    given++;
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': body.length }).end(body);
  }).listen(port, host);
  return {
    url: (name) => `https://${PHOTO_NAME}:${port}/${name}`,
    env: { NODE_EXTRA_CA_CERTS: cert, NODE_OPTIONS: `--import ${new URL('photo-dns.mjs', import.meta.url).href}` },
    get given() { return given; },
    stop: () => { server.closeAllConnections(); server.close(); },
  };
}
