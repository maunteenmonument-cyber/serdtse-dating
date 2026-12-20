// Сквозной тест. Нужен PostgreSQL:  DATABASE_URL=postgres://user@host/db npm test
// ВНИМАНИЕ: таблицы в указанной базе очищаются. Используйте отдельную тестовую базу.
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dating-'));
process.env.ADMIN_EMAIL = 'admin@test.io';
process.env.ADMIN_PASSWORD = 'adminpass123';
const assert = require('assert');
const WebSocket = require('ws');
const db = require('./db');
const { start } = require('./index');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const filesIn = (d) => fs.readdirSync(path.join(process.env.DATA_DIR, d));

(async () => {
  await db.init();
  await db.q('TRUNCATE users RESTART IDENTITY CASCADE');
  const s = await start(0);
  const base = `http://127.0.0.1:${s.port}`;
  const call = async (method, url, { token, body, form } = {}) => {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    let payload;
    if (form) payload = form; else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + url, { method, headers, body: payload });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  const file = (field, buf, name = 'a.png') => { const f = new FormData(); f.append(field, new Blob([buf]), name); return f; };
  const reg = (email, name, gender, looking_for, birthdate = '1995-05-05', consent = true) =>
    call('POST', '/api/auth/register', { body: { email, password: 'password123', name, birthdate, gender, looking_for, consent } });

  // 18+ и согласие
  const minor = new Date(); minor.setFullYear(minor.getFullYear() - 17);
  assert.equal((await reg('kid@t.io', 'Kid', 'male', 'female', minor.toISOString().slice(0, 10))).status, 400);
  assert.equal((await reg('nc@t.io', 'NoConsent', 'male', 'female', '1990-01-01', false)).status, 400);

  const a = (await reg('a@t.io', 'Аня', 'female', 'male')).data;
  const b = (await reg('b@t.io', 'Борис', 'male', 'female')).data;
  assert(a.token && b.token);
  assert.equal(a.emailVerificationRequired, true);
  assert.equal((await call('GET', '/api/feed', { token: a.token })).status, 403);
  assert.equal((await call('POST', '/api/auth/verify-email', { body: { token: a.devVerificationToken } })).status, 200);
  assert.equal((await call('POST', '/api/auth/verify-email', { body: { token: b.devVerificationToken } })).status, 200);
  assert.equal((await call('POST', '/api/auth/verify-email', { body: { token: a.devVerificationToken } })).status, 400);
  assert.equal((await reg('a@t.io', 'X', 'female', 'male')).status, 409);
  const row = await db.one("SELECT consent_at, consent_version FROM users WHERE email='a@t.io'");
  assert(row.consent_at && row.consent_version); // факт согласия сохранён

  assert.equal((await call('GET', '/api/feed', { token: a.token })).status, 403);
  assert.equal((await call('POST', '/api/me/photos', { token: a.token, form: file('photo', Buffer.from('<?php evil ?>'), 'x.png') })).status, 400);

  for (const u of [a, b]) {
    assert.equal((await call('POST', '/api/me/photos', { token: u.token, form: file('photo', PNG) })).status, 200);
    const v = await call('GET', '/api/me/verification', { token: u.token });
    assert.equal(v.data.status, 'awaiting'); assert(v.data.gesture);
    assert.equal((await call('POST', '/api/me/verification', { token: u.token, form: file('selfie', PNG) })).status, 200);
  }
  assert.equal(filesIn('selfies').length, 2);

  // фото отдаются сервером; левые имена нет
  const photoUrl = (await call('GET', '/api/me', { token: a.token })).data.photos[0].url;
  const pr = await call('GET', photoUrl);
  assert.equal(pr.status, 200); assert(pr.data.equals(PNG));
  assert.equal((await call('GET', '/photos/..%2f..%2fapp.db')).status, 404);
  assert.equal((await call('GET', '/photos/notahash.png')).status, 404);

  // админ
  const adm = (await call('POST', '/api/auth/login', { body: { email: 'admin@test.io', password: 'adminpass123' } })).data;
  assert.equal((await call('GET', '/api/admin/verifications', { token: a.token })).status, 403);
  const pend = (await call('GET', '/api/admin/verifications', { token: adm.token })).data;
  assert.equal(pend.length, 2);
  assert.equal((await call('GET', `/api/admin/verifications/${pend[0].id}/selfie`, { token: adm.token })).status, 200);
  assert.equal((await call('GET', `/api/admin/verifications/${pend[0].id}/selfie`)).status, 401);
  for (const p of pend) assert.equal((await call('POST', `/api/admin/verifications/${p.id}`, { token: adm.token, body: { approve: true } })).status, 200);
  assert.equal(filesIn('selfies').length, 0); // селфи удалены после решения

  // лента, лайки
  const feedA = (await call('GET', '/api/feed', { token: a.token })).data;
  assert.equal(feedA.length, 1); assert.equal(feedA[0].name, 'Борис'); assert.equal(feedA[0].email, undefined);
  const idB = feedA[0].id;
  const idA = (await call('GET', '/api/me', { token: a.token })).data.id;
  assert.equal((await call('POST', `/api/chats/${idB}/messages`, { token: a.token, body: { text: 'привет' } })).status, 403);

  // WebSocket: Борис слушает
  const events = [];
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  await new Promise((r) => ws.on('open', r));
  ws.on('message', (d) => events.push(JSON.parse(d)));
  ws.send(JSON.stringify({ type: 'auth', token: b.token }));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(events[0]?.type, 'ready');
  // с чужим токеном соединение закрывается
  const bad = new WebSocket(base.replace('http', 'ws') + '/ws');
  await new Promise((r) => bad.on('open', r));
  const closed = new Promise((r) => bad.on('close', (code) => r(code)));
  bad.send(JSON.stringify({ type: 'auth', token: 'garbage' }));
  assert.equal(await closed, 4001);

  assert.equal((await call('POST', '/api/swipe', { token: a.token, body: { userId: idB, like: true } })).data.match, false);
  assert.equal((await call('POST', '/api/swipe', { token: b.token, body: { userId: idA, like: true } })).data.match, true);
  assert.equal((await call('GET', '/api/matches', { token: a.token })).data.length, 1);
  assert.equal((await call('POST', '/api/swipe', { token: a.token, body: { userId: 99999, like: true } })).status, 404);

  // чат + пуш по WebSocket
  assert.equal((await call('POST', `/api/chats/${idB}/messages`, { token: a.token, body: { text: 'привет' } })).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  const pushed = events.find((e) => e.type === 'message');
  assert(pushed && pushed.peer === idA && pushed.message.text === 'привет' && pushed.message.mine === false);
  const msgs = (await call('GET', `/api/chats/${idA}/messages`, { token: b.token })).data;
  assert.equal(msgs.length, 1);

  // жалоба и блокировка
  assert.equal((await call('POST', '/api/report', { token: b.token, body: { userId: idA, reason: 'спам' } })).status, 200);
  assert.equal((await call('GET', '/api/admin/reports', { token: adm.token })).data.length, 1);
  await call('POST', '/api/block', { token: b.token, body: { userId: idA } });
  assert.equal((await call('POST', `/api/chats/${idA}/messages`, { token: b.token, body: { text: 'x' } })).status, 403);
  assert.equal((await call('GET', '/api/matches', { token: a.token })).data.length, 0);

  // удаление аккаунта: нужен пароль, всё стирается, файлы тоже
  assert.equal((await call('DELETE', '/api/me', { token: a.token, body: { password: 'wrong' } })).status, 403);
  assert.equal((await call('DELETE', '/api/me', { token: adm.token, body: { password: 'adminpass123' } })).status, 400);
  assert.equal(filesIn('photos').length, 2);
  assert.equal((await call('DELETE', '/api/me', { token: a.token, body: { password: 'password123' } })).status, 200);
  assert.equal(filesIn('photos').length, 1);
  assert.equal((await call('GET', '/api/me', { token: a.token })).status, 401); // токен больше не работает
  assert.equal((await call('GET', photoUrl)).status, 404);
  const left = await db.one("SELECT (SELECT COUNT(*)::int FROM messages) m, (SELECT COUNT(*)::int FROM swipes) s, (SELECT COUNT(*)::int FROM reports) r, (SELECT COUNT(*)::int FROM blocks) k");
  assert.deepEqual(left, { m: 0, s: 0, r: 0, k: 0 }); // следов не осталось
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'a@t.io', password: 'password123' } })).status, 401);

  assert.equal((await call('GET', '/healthz')).status, 200);
  ws.close();
  await s.close();
  await db.pool.end();
  console.log('ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
  process.exit(0);
})().catch((e) => { console.error('ТЕСТ УПАЛ:', e); process.exit(1); });
