'use strict';

const byId = id => document.getElementById(id);
const isHost = location.pathname === '/host';
const hostKeyName = 'association-host';
const browserKey = 'association-browser';
let key = sessionStorage.getItem(hostKeyName) || '';
let browser = localStorage.getItem(browserKey);
if (!browser) {
  browser = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() :
    Array.from(crypto.getRandomValues(new Uint8Array(18)), number => number.toString(16).padStart(2, '0')).join('');
  localStorage.setItem(browserKey, browser);
}
let current = null;
let lastRound;
let lastCloud;
let busy = false;
let polling;

async function api(path, payload) {
  const headers = { 'X-Browser-ID': browser };
  if (path === 'host') headers.Authorization = 'Bearer ' + key;
  if (payload) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/' + path, {
    method: payload ? 'POST' : 'GET',
    headers,
    body: payload ? JSON.stringify(payload) : undefined
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

function draw(words) {
  const signature = JSON.stringify(words);
  if (signature === lastCloud) return;
  lastCloud = signature;
  const cloud = byId('cloud');
  cloud.replaceChildren();
  if (!words.length) {
    cloud.textContent = 'Здесь появятся первые ассоциации';
    return;
  }
  const max = words[0][1];
  const bands = new Map();
  words.forEach(([word, count], index) => {
    const label = document.createElement('span');
    label.className = 'word';
    label.textContent = word;
    label.title = String(count);
    label.setAttribute('aria-label', word + ' — ' + count);
    label.style.setProperty('--weight', max === 1 ? '.25' : String(Math.log(count) / Math.log(max)));
    label.dataset.color = index % 4;
    const band = Math.floor(Math.sqrt(index));
    if (!bands.has(band)) bands.set(band, []);
    bands.get(band).push(label);
  });
  const rows = [...bands.values()];
  const arranged = [];
  rows.forEach((row, index) => index % 2 ? arranged.unshift(row) : arranged.push(row));
  arranged.forEach(labels => {
    const row = document.createElement('div');
    row.className = 'cloud-row';
    row.append(...labels);
    cloud.append(row);
  });
}

function render(state) {
  current = state;
  const { round, submitted, total, words } = state;
  byId('status').textContent = round ? (round.active ? 'Раунд открыт' : 'Раунд завершён') : '';
  byId('results').hidden = !isHost && !round;
  byId('total').textContent = 'Ответов: ' + total;
  draw(words);
  if (isHost) {
    byId('login').hidden = true;
    byId('host').hidden = false;
    byId('start').hidden = Boolean(round?.active);
    byId('stop').hidden = !round?.active;
    byId('start-button').textContent = round ? 'Начать новый раунд' : 'Начать раунд';
    byId('results-title').textContent = round?.prompt || 'Облако слов';
    return;
  }
  if (lastRound !== round?.id) {
    byId('answer').reset();
    lastRound = round?.id;
  }
  byId('topic').textContent = round?.prompt || 'Ожидаем начала раунда';
  byId('answer').hidden = !round?.active || submitted;
  byId('message').textContent = !round ? 'Форма откроется автоматически.' :
    submitted ? 'Ваши ассоциации приняты.' :
    round.active ? 'Напишите три ассоциации с темой.' : 'Ведущий завершил сбор ответов.';
}

function showError(error) {
  byId('notice').textContent = error.message || 'Проверьте подключение к интернету.';
  if (isHost && error.status === 401) {
    key = '';
    sessionStorage.removeItem(hostKeyName);
    byId('host').hidden = true;
    byId('results').hidden = true;
    byId('login').hidden = false;
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  try {
    await polling;
    const state = await action();
    byId('notice').textContent = '';
    render(state);
  } catch (error) {
    showError(error);
  } finally {
    busy = false;
  }
}

byId('participant').hidden = isHost;
byId('login').hidden = !isHost || !!key;
byId('login-form').addEventListener('submit', event => {
  event.preventDefault();
  const field = event.currentTarget.elements.key;
  run(async () => {
    key = field.value.trim();
    const state = await api('host');
    sessionStorage.setItem(hostKeyName, key);
    field.value = '';
    return state;
  });
});
byId('start').addEventListener('submit', event => {
  event.preventDefault();
  const prompt = event.currentTarget.elements.prompt.value.trim();
  run(() => api('host', { action: 'start', prompt, round: current?.round?.id ?? null }));
});
byId('stop').addEventListener('click', () => {
  run(() => api('host', { action: 'stop', round: current?.round?.id }));
});
byId('answer').addEventListener('submit', event => {
  event.preventDefault();
  const words = [...new FormData(event.currentTarget).values()];
  run(() => api('answer', { round: current?.round?.id, words }));
});
if (isHost) {
  const url = new URL('/', location);
  byId('join-link').href = byId('join-link').textContent = url.href;
  if (typeof qrcode === 'function') {
    const code = qrcode(0, 'M');
    code.addData(url.href);
    code.make();
    byId('qr').src = code.createDataURL(5, 20);
    byId('qr').hidden = false;
  }
  byId('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url.href);
      byId('notice').textContent = 'Ссылка скопирована.';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(byId('join-link'));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }
  });
}
function refresh() {
  if (busy || polling || (isHost && !key)) return;
  polling = api(isHost ? 'host' : 'state').then(render).catch(showError).finally(() => {
    polling = undefined;
  });
}
refresh();
setInterval(refresh, 1200);
