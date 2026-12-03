import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const data = resolve(process.env.DATA_DIR || 'data');
mkdirSync(data, { recursive: true });
const db = new DatabaseSync(resolve(data, 'cloud.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS rounds (
    id INTEGER PRIMARY KEY, prompt TEXT NOT NULL, active INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entries (
    round INTEGER NOT NULL, browser TEXT NOT NULL,
    first TEXT NOT NULL, second TEXT NOT NULL, third TEXT NOT NULL,
    PRIMARY KEY (round, browser)
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
const generated = randomBytes(32).toString('hex');
db.prepare("INSERT OR IGNORE INTO settings VALUES ('host', ?)").run(generated);
const secret = process.env.HOST_KEY || db.prepare("SELECT value FROM settings WHERE key = 'host'").get().value;
const latest = db.prepare('SELECT * FROM rounds ORDER BY id DESC LIMIT 1');
const assets = new Map([
  ['/', ['text/html', 'index.html']],
  ['/host', ['text/html', 'index.html']],
  ['/app.js', ['text/javascript', 'app.js']],
  ['/style.css', ['text/css', 'style.css']],
  ['/qr.js', ['text/javascript', 'qr.js']],
].map(([path, [type, file]]) => [path, [type, readFileSync(new URL('public/' + file, import.meta.url))]]));

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function authorized(req) {
  const supplied = Buffer.from(req.headers.authorization || '');
  const expected = Buffer.from('Bearer ' + secret);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function body(req) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 4096) throw new Error('Слишком большой запрос.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

function normalize(word) {
  return word.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru').replaceAll('ё', 'е');
}

function state(browser) {
  const round = latest.get();
  if (!round) return { round: null, total: 0, words: [] };
  const entries = db.prepare('SELECT browser, first, second, third FROM entries WHERE round = ?').all(round.id);
  const counts = new Map();
  for (const { first, second, third } of entries) {
    for (const word of [first, second, third]) counts.set(word, (counts.get(word) || 0) + 1);
  }
  const words = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'));
  return { round, words, total: entries.length, submitted: entries.some(entry => entry.browser === browser) };
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
  const path = req.url.split('?')[0];
  try {
    if (req.method === 'GET' && assets.has(path)) {
      const [type, content] = assets.get(path);
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      return res.end(content);
    }
    const browser = req.headers['x-browser-id'];
    if (path === '/api/state' && req.method === 'GET') return send(res, 200, state(browser));
    if (path === '/api/host' && !authorized(req)) return send(res, 401, { error: 'Неверный ключ ведущего.' });
    if (path === '/api/host' && req.method === 'GET') return send(res, 200, state());
    if (path === '/api/host' && req.method === 'POST') {
      const { action, prompt, round: expected } = await body(req);
      const round = latest.get();
      if ((round?.id ?? null) !== expected) return send(res, 409, { error: 'Раунд изменился. Попробуйте снова.' });
      if (action === 'start' && !round?.active && typeof prompt === 'string' && prompt.trim() && prompt.length <= 140) {
        db.prepare('INSERT INTO rounds (prompt, active) VALUES (?, 1)').run(prompt.trim());
        return send(res, 200, state());
      }
      if (action === 'stop' && round?.active) {
        db.prepare('UPDATE rounds SET active = 0 WHERE id = ?').run(round.id);
        return send(res, 200, state());
      }
      return send(res, 400, { error: 'Проверьте тему и состояние раунда.' });
    }
    if (path === '/api/answer' && req.method === 'POST') {
      const { round: id, words } = await body(req);
      const round = latest.get();
      if (!round?.active || round.id !== id) return send(res, 409, { error: 'Этот раунд уже завершён.' });
      if (!/^[\da-f-]{36}$/i.test(browser || '') || !Array.isArray(words) || words.length !== 3 ||
          !words.every(word => typeof word === 'string' && word.length <= 40 && /[\p{L}\p{N}]/u.test(word))) {
        return send(res, 400, { error: 'Заполните все три поля. До 40 символов в каждом.' });
      }
      db.prepare('INSERT OR IGNORE INTO entries VALUES (?, ?, ?, ?, ?)').run(id, browser, ...words.map(normalize));
      return send(res, 200, state(browser));
    }
    return send(res, 404, { error: 'Страница не найдена.' });
  } catch (error) {
    if (error instanceof SyntaxError || error.message === 'Слишком большой запрос.') {
      return send(res, 400, { error: 'Не удалось прочитать ответ.' });
    }
    console.error(error);
    return send(res, 500, { error: 'Ошибка сервера. Попробуйте снова.' });
  }
});

server.listen(Number(process.env.PORT || 3000), process.env.BIND_HOST || '0.0.0.0', () => {
  const address = 'http://localhost:' + server.address().port;
  console.log('Участники: ' + address);
  console.log('Ведущий: ' + address + '/host');
  if (!process.env.HOST_KEY) console.log('Ключ ведущего: ' + secret);
});
