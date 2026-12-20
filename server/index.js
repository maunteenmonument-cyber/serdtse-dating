const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const { WebSocketServer } = require('ws');
const db = require('./db');
const { createStorage } = require('./storage');

const IS_PROD = process.env.NODE_ENV === 'production';
const CONSENT_VERSION = '2026-12-20'; // меняйте при изменении политики/соглашения
const GESTURES = [
  'Покажите «peace» (V) правой рукой',
  'Покажите большой палец вверх левой рукой',
  'Поднимите три пальца правой рукой',
  'Прикоснитесь указательным пальцем к носу',
  'Покажите открытую ладонь у щеки',
  'Покажите «ок» левой рукой',
];
const GENDERS = ['male', 'female', 'other'];
const LOOKING = ['male', 'female', 'any'];
const FILE_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  if (IS_PROD) throw new Error('В production обязательно задайте JWT_SECRET');
  JWT_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('JWT_SECRET не задан: используется временный ключ (входы сбросятся после перезапуска)');
}

const storage = createStorage();

// ---------- вспомогательное ----------
function ageOf(birthdate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(birthdate))) return null;
  const b = new Date(birthdate);
  if (isNaN(b)) return null;
  const n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  if (n.getMonth() < b.getMonth() || (n.getMonth() === b.getMonth() && n.getDate() < b.getDate())) a--;
  return a;
}
const clean = (s, max) => String(s ?? '').trim().slice(0, max);
const signToken = (u) => jwt.sign({ id: u.id }, JWT_SECRET, { expiresIn: '30d' });
const httpError = (status, message) => Object.assign(new Error(message), { status });

async function userFromToken(raw) {
  const { id } = jwt.verify(String(raw || '').replace(/^Bearer /, ''), JWT_SECRET);
  const u = await db.one('SELECT * FROM users WHERE id=$1', [id]);
  return u && !u.banned ? u : null;
}
async function auth(req, res, next) {
  try {
    const u = await userFromToken(req.headers.authorization);
    if (!u) return res.status(401).json({ error: 'Требуется вход' });
    req.user = u;
    next();
  } catch { res.status(401).json({ error: 'Требуется вход' }); }
}
const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Нет доступа' }));

async function photosOf(userId) {
  const rows = await db.all('SELECT id, file FROM photos WHERE user_id=$1 ORDER BY position, id', [userId]);
  return rows.map((p) => ({ id: p.id, url: `/photos/${p.file}` }));
}
async function publicUser(u) {
  return { id: u.id, name: u.name, age: ageOf(u.birthdate), gender: u.gender, city: u.city, bio: u.bio, verified: u.verified, photos: await photosOf(u.id) };
}
async function selfUser(u) {
  return { ...(await publicUser(u)), email: u.email, email_verified: !!u.email_verified, verification_skipped: !!u.verification_skipped, looking_for: u.looking_for, birthdate: u.birthdate, role: u.role, locale: u.locale || 'en', location_enabled: !!u.location_enabled, nearby_visible: !!u.nearby_visible, profile_setup_completed: !!u.profile_setup_completed };
}
async function isBlocked(a, b) {
  return !!(await db.one('SELECT 1 FROM blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)', [a, b]));
}
async function isMatch(a, b) {
  const r = await db.one('SELECT COUNT(*)::int c FROM swipes WHERE liked AND ((from_id=$1 AND to_id=$2) OR (from_id=$2 AND to_id=$1))', [a, b]);
  return r.c === 2 && !(await isBlocked(a, b));
}

// ---------- WebSocket (чат в реальном времени) ----------
const sockets = new Map(); // userId -> Set<ws>
function pushTo(userId, payload) {
  const set = sockets.get(userId);
  if (!set) return;
  const data = JSON.stringify(payload);
  for (const ws of set) if (ws.readyState === 1) ws.send(data);
}
function dropSockets(userId) {
  for (const ws of sockets.get(userId) || []) ws.close(4001, 'closed');
  sockets.delete(userId);
}
function attachWebSocket(server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  wss.on('connection', (ws) => {
    let userId = null;
    const timer = setTimeout(() => { if (!userId) ws.close(4000, 'auth timeout'); }, 5000);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', async (raw) => {
      if (userId) return; // клиент только слушает; отправка идёт через REST
      try {
        const msg = JSON.parse(raw.toString());
        const u = msg.type === 'auth' ? await userFromToken(msg.token) : null;
        if (!u) return ws.close(4001, 'unauthorized');
        userId = u.id;
        clearTimeout(timer);
        if (!sockets.has(userId)) sockets.set(userId, new Set());
        sockets.get(userId).add(ws);
        ws.send(JSON.stringify({ type: 'ready' }));
      } catch { ws.close(4001, 'unauthorized'); }
    });
    ws.on('close', () => {
      clearTimeout(timer);
      if (userId) { const s = sockets.get(userId); s?.delete(ws); if (s && !s.size) sockets.delete(userId); }
    });
  });
  const ping = setInterval(() => {
    for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
  }, 30000);
  wss.on('close', () => clearInterval(ping));
  return wss;
}

// ---------- загрузка файлов ----------
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024, files: 1 } });
function sniffImage(buf) { // тип определяем по содержимому, а не по заявленному mimetype
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
async function saveImage(kind, buf) {
  const ext = sniffImage(buf);
  if (!ext) return null;
  const name = crypto.randomBytes(16).toString('hex') + '.' + ext;
  await storage.put(kind, name, buf);
  return name;
}
const single = (field) => (req, res, next) =>
  upload.single(field)(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Файл больше 6 МБ' : 'Ошибка загрузки' });
    next();
  });
async function sendFile(res, kind, file, cache) {
  if (!FILE_RE.test(file)) return res.status(404).end();
  const f = await storage.get(kind, file);
  if (!f) return res.status(404).end();
  res.set({ 'Content-Type': MIME[file.split('.').pop()], 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' });
  if (f.size) res.set('Content-Length', String(f.size));
  f.stream.on('error', () => res.destroy());
  f.stream.pipe(res);
}

// ---------- приложение ----------
function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: { directives: { ...helmet.contentSecurityPolicy.getDefaultDirectives(), 'img-src': ["'self'", 'data:', 'blob:'], 'connect-src': ["'self'", 'ws:', 'wss:'] } },
  }));
  // Same-origin is the default. Explicitly allow only trusted browser origins.
  // Native mobile clients generally do not send an Origin header.
  const allowedOrigins = new Set(
    String(process.env.APP_ORIGINS || '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
  );
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) return callback(null, true);
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  }));
  app.use(express.json({ limit: '50kb' }));

  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: IS_PROD ? 30 : 1000, standardHeaders: true, legacyHeaders: false });
  const msgLimiter = rateLimit({ windowMs: 60 * 1000, limit: 40, keyGenerator: (req) => String(req.user?.id || req.ip), validate: false });

  // публичные фото: имена непредсказуемы (128 бит)
  app.get('/photos/:file', (req, res) => sendFile(res, 'photos', req.params.file, 'public, max-age=604800, immutable'));

  // ----- авторизация -----
  app.post('/api/auth/register', authLimiter, async (req, res) => {
    const b = req.body || {};
    const email = clean(b.email, 200).toLowerCase();
    const name = clean(b.name, 40);
    const password = String(b.password || '');
    const age = ageOf(b.birthdate);
    if (b.consent !== true) return res.status(400).json({ error: 'Необходимо принять политику конфиденциальности и пользовательское соглашение' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Некорректный email' });
    if (password.length < 8 || password.length > 200) return res.status(400).json({ error: 'Пароль от 8 символов' });
    if (!name) return res.status(400).json({ error: 'Укажите имя' });
    if (age === null || age > 99) return res.status(400).json({ error: 'Некорректная дата рождения' });
    if (age < 18) return res.status(400).json({ error: 'Сервис только для лиц старше 18 лет' });
    if (!GENDERS.includes(b.gender) || !LOOKING.includes(b.looking_for)) return res.status(400).json({ error: 'Укажите пол и кого ищете' });
    if (await db.one('SELECT 1 FROM users WHERE email=$1', [email])) return res.status(409).json({ error: 'Email уже занят' });
    const u = await db.one(
      `INSERT INTO users (email,password_hash,name,birthdate,gender,looking_for,consent_at,consent_version)
       VALUES ($1,$2,$3,$4,$5,$6, now(), $7) RETURNING *`,
      [email, await bcrypt.hash(password, 10), name, b.birthdate, b.gender, b.looking_for, CONSENT_VERSION]);
    res.json({ token: signToken(u), user: await selfUser(u) });
  });

  app.post('/api/auth/login', authLimiter, async (req, res) => {
    const email = clean(req.body?.email, 200).toLowerCase();
    const u = await db.one('SELECT * FROM users WHERE email=$1', [email]);
    if (!u || !(await bcrypt.compare(String(req.body?.password || ''), u.password_hash))) return res.status(401).json({ error: 'Неверный email или пароль' });
    if (u.banned) return res.status(403).json({ error: 'Аккаунт заблокирован' });
    res.json({ token: signToken(u), user: await selfUser(u) });
  });

  // ----- профиль -----
  app.get('/api/me', auth, async (req, res) => res.json(await selfUser(req.user)));

  app.post('/api/me/location/consent', auth, async (req, res) => {
    const enabled = req.body?.enabled === true;
    if (enabled) {
      await db.q('UPDATE users SET location_enabled=TRUE WHERE id=$1', [req.user.id]);
    } else {
      await db.q('UPDATE users SET location_enabled=FALSE, location_lat=NULL, location_lon=NULL, location_updated_at=NULL WHERE id=$1', [req.user.id]);
    }
    res.json({ ok: true, enabled });
  });

  app.post('/api/me/location', auth, async (req, res) => {
    const lat = Number(req.body?.lat), lon = Number(req.body?.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) return res.status(400).json({ error: 'Некорректные координаты' });
    const result = await db.one(`UPDATE users SET location_lat=round($1::numeric,5)::double precision,
      location_lon=round($2::numeric,5)::double precision, location_updated_at=now()
      WHERE id=$3 AND location_enabled=TRUE
        AND (location_updated_at IS NULL OR location_updated_at < now() - interval '15 seconds')
      RETURNING id`, [lat, lon, req.user.id]);
    if (!result) {
      const current = await db.one('SELECT location_enabled FROM users WHERE id=$1', [req.user.id]);
      if (!current?.location_enabled) return res.status(403).json({ error: 'Сначала включите передачу геолокации в профиле' });
      return res.status(429).json({ error: 'Слишком частое обновление геолокации' });
    }
    res.json({ ok: true });
  });

  app.put('/api/me', auth, async (req, res) => {
    const b = req.body || {};
    const name = clean(b.name ?? req.user.name, 40) || req.user.name;
    const city = clean(b.city ?? req.user.city, 60);
    const bio = clean(b.bio ?? req.user.bio, 1000);
    const looking = LOOKING.includes(b.looking_for) ? b.looking_for : req.user.looking_for;
    const locale = ['en','ru','uk','de','es','fr'].includes(b.locale) ? b.locale : (req.user.locale || 'en');
    const u = await db.one('UPDATE users SET name=$1, city=$2, bio=$3, looking_for=$4, locale=$5, profile_setup_completed=TRUE WHERE id=$6 RETURNING *', [name, city, bio, looking, locale, req.user.id]);
    res.json(await selfUser(u));
  });

  // Удаление аккаунта и всех данных (требование закона о ПДн и магазинов приложений)
  app.delete('/api/me', auth, async (req, res) => {
    if (req.user.role === 'admin') return res.status(400).json({ error: 'Администратора нельзя удалить через приложение' });
    if (!(await bcrypt.compare(String(req.body?.password || ''), req.user.password_hash))) return res.status(403).json({ error: 'Неверный пароль' });
    const files = await db.all('SELECT file FROM photos WHERE user_id=$1', [req.user.id]);
    const selfies = await db.all('SELECT selfie_file FROM verifications WHERE user_id=$1 AND selfie_file IS NOT NULL', [req.user.id]);
    await db.q('DELETE FROM users WHERE id=$1', [req.user.id]); // каскадом: фото, заявки, лайки, сообщения, блокировки, жалобы
    await Promise.all([...files.map((f) => storage.remove('photos', f.file)), ...selfies.map((s) => storage.remove('selfies', s.selfie_file))]);
    dropSockets(req.user.id);
    res.json({ ok: true });
  });

  app.post('/api/me/photos', auth, single('photo'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Файл не получен' });
    const { c } = await db.one('SELECT COUNT(*)::int c FROM photos WHERE user_id=$1', [req.user.id]);
    if (c >= 6) return res.status(400).json({ error: 'Не больше 6 фото' });
    const file = await saveImage('photos', req.file.buffer);
    if (!file) return res.status(400).json({ error: 'Разрешены только JPG, PNG, WEBP' });
    await db.q('INSERT INTO photos (user_id,file,position) VALUES ($1,$2,$3)', [req.user.id, file, c]);
    res.json(await selfUser(req.user));
  });

  app.delete('/api/me/photos/:id', auth, async (req, res) => {
    const p = await db.one('DELETE FROM photos WHERE id=$1 AND user_id=$2 RETURNING file', [Number(req.params.id) || 0, req.user.id]);
    if (!p) return res.status(404).json({ error: 'Фото не найдено' });
    await storage.remove('photos', p.file);
    res.json(await selfUser(req.user));
  });

  // ----- верификация -----
  const currentVerification = (userId) => db.one('SELECT * FROM verifications WHERE user_id=$1 ORDER BY id DESC LIMIT 1', [userId]);

  app.get('/api/me/verification', auth, async (req, res) => {
    const v = await currentVerification(req.user.id);
    if (!v) {
      const created = await db.one("INSERT INTO verifications (user_id, gesture) VALUES ($1,$2) RETURNING *", [req.user.id, GESTURES[crypto.randomInt(GESTURES.length)]]);
      return res.json({ verified: req.user.verified, status: created.status, gesture: created.gesture, note: '' });
    }
    res.json({ verified: req.user.verified, status: v.status, gesture: v.gesture, note: v.note || '', reviewed_at: v.reviewed_at || null });
  });

  app.post('/api/me/verification/skip', auth, async (req, res) => {
    const v = await currentVerification(req.user.id);
    if (v?.selfie_file) await storage.remove('selfies', v.selfie_file);
    if (v) await db.q("UPDATE verifications SET status='skipped', selfie_file=NULL WHERE id=$1", [v.id]);
    const u = await db.one('UPDATE users SET verification_skipped=TRUE WHERE id=$1 RETURNING *', [req.user.id]);
    res.json({ ok: true, user: await selfUser(u) });
  });

  app.post('/api/me/verification/restart', auth, async (req, res) => {
    if (req.user.verified) return res.status(400).json({ error: 'Профиль уже подтверждён' });
    const previous = await currentVerification(req.user.id);
    if (previous?.status === 'pending') return res.status(400).json({ error: 'Заявка уже ожидает проверки' });
    const v = await db.one('INSERT INTO verifications (user_id, gesture) VALUES ($1,$2) RETURNING *',
      [req.user.id, GESTURES[crypto.randomInt(GESTURES.length)]]);
    await db.q('UPDATE users SET verification_skipped=FALSE WHERE id=$1', [req.user.id]);
    res.json({ status: v.status, gesture: v.gesture });
  });

  app.post('/api/me/verification', auth, single('selfie'), async (req, res) => {
    if (req.user.verified) return res.status(400).json({ error: 'Вы уже верифицированы' });
    const v = await currentVerification(req.user.id);
    if (!v || v.status !== 'awaiting') return res.status(400).json({ error: 'Нет активной заявки' });
    if (!req.file) return res.status(400).json({ error: 'Файл не получен' });
    if (!(await db.one('SELECT 1 FROM photos WHERE user_id=$1', [req.user.id]))) return res.status(400).json({ error: 'Сначала загрузите хотя бы одно фото в анкету' });
    const file = await saveImage('selfies', req.file.buffer);
    if (!file) return res.status(400).json({ error: 'Разрешены только JPG, PNG, WEBP' });
    await db.q("UPDATE verifications SET selfie_file=$1, status='pending' WHERE id=$2", [file, v.id]);
    res.json({ status: 'pending' });
  });

  // ----- лента, лайки -----
  app.post('/api/me/nearby/consent', auth, async (req, res) => {
    const enabled = req.body?.enabled === true;
    await db.q('UPDATE users SET nearby_visible=$1 WHERE id=$2', [enabled, req.user.id]);
    res.json({ ok: true, nearby_visible: enabled });
  });

  app.get('/api/nearby', auth, async (req, res) => {
    const me = await db.one('SELECT id, city, gender, looking_for, location_enabled, location_lat, location_lon, location_updated_at FROM users WHERE id=$1', [req.user.id]);
    const rows = await db.all(`
      SELECT u.*,
        CASE WHEN $5::boolean AND u.location_lat IS NOT NULL AND u.location_updated_at > now() - interval '2 minutes'
          THEN 6371 * acos(LEAST(1, GREATEST(-1,
            sin(radians($6::double precision)) * sin(radians(u.location_lat)) +
            cos(radians($6::double precision)) * cos(radians(u.location_lat)) *
            cos(radians(u.location_lon) - radians($7::double precision))
          ))) ELSE NULL END AS distance_km
      FROM users u
      WHERE u.id <> $1 AND u.role='user' AND NOT u.banned AND u.nearby_visible=TRUE
        AND ($2='any' OR u.gender=$2)
        AND (u.looking_for='any' OR u.looking_for=$3)
        AND EXISTS (SELECT 1 FROM photos p WHERE p.user_id=u.id)
        AND (lower(trim(u.city))=lower(trim($4)) OR
          ($5::boolean AND u.location_lat IS NOT NULL AND u.location_updated_at > now() - interval '2 minutes'
            AND 6371 * acos(LEAST(1, GREATEST(-1,
              sin(radians($6::double precision)) * sin(radians(u.location_lat)) +
              cos(radians($6::double precision)) * cos(radians(u.location_lat)) *
              cos(radians(u.location_lon) - radians($7::double precision))
            ))) <= 50))
        AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.from_id=$1 AND s.to_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=$1))
      ORDER BY CASE WHEN lower(trim(u.city))=lower(trim($4)) THEN 0 ELSE 1 END, distance_km NULLS LAST
      LIMIT 50`, [me.id, me.looking_for, me.gender, me.city || '', !!(me.location_enabled && me.location_lat != null && me.location_lon != null && me.location_updated_at && new Date(me.location_updated_at).getTime() > Date.now()-120000), me.location_lat, me.location_lon]);
    res.json(await Promise.all(rows.map(async (u) => {
      const pub = await publicUser(u);
      const km = Number(u.distance_km);
      return { ...pub, distance_label: Number.isFinite(km) ? (km < 5 ? 'Рядом' : 'до ' + (Math.ceil(km / 5) * 5) + ' км') : 'Ваш город' };
    })));
  });

  app.get('/api/feed', auth, async (req, res) => {
    const me = req.user;
    const minRaw = Number(req.query.minAge), maxRaw = Number(req.query.maxAge);
    const minAge = Number.isInteger(minRaw) && minRaw >= 18 && minRaw <= 99 ? minRaw : null;
    const maxAge = Number.isInteger(maxRaw) && maxRaw >= 18 && maxRaw <= 99 ? maxRaw : null;
    const city = clean(req.query.city, 60);
    if (minAge !== null && maxAge !== null && minAge > maxAge) return res.status(400).json({ error: 'Минимальный возраст не может быть больше максимального' });
    const rows = await db.all(`
      SELECT u.* FROM users u
      WHERE u.id <> $1 AND NOT u.banned AND u.role='user'
        AND ($2='any' OR u.gender=$2)
        AND (u.looking_for='any' OR u.looking_for=$3)
        AND ($4::int IS NULL OR EXTRACT(YEAR FROM age(CURRENT_DATE, u.birthdate::date)) >= $4)
        AND ($5::int IS NULL OR EXTRACT(YEAR FROM age(CURRENT_DATE, u.birthdate::date)) <= $5)
        AND ($6='' OR u.city ILIKE '%' || $6 || '%')
        AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.from_id=$1 AND s.to_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=$1))
        AND EXISTS (SELECT 1 FROM photos p WHERE p.user_id=u.id)
      ORDER BY RANDOM() LIMIT 20`, [me.id, me.looking_for, me.gender, minAge, maxAge, city]);
    res.json(await Promise.all(rows.map(publicUser)));
  });

  app.post('/api/swipe', auth, async (req, res) => {
    const to = Number(req.body?.userId);
    const liked = !!req.body?.like;
    const target = Number.isInteger(to) ? await db.one('SELECT * FROM users WHERE id=$1 AND NOT banned', [to]) : null;
    if (!target || to === req.user.id || (await isBlocked(req.user.id, to))) return res.status(404).json({ error: 'Пользователь не найден' });
    await db.q(`INSERT INTO swipes (from_id,to_id,liked) VALUES ($1,$2,$3)
      ON CONFLICT (from_id,to_id) DO UPDATE SET liked=EXCLUDED.liked, created_at=now()`, [req.user.id, to, liked]);
    const match = liked && !!(await db.one('SELECT 1 FROM swipes WHERE from_id=$1 AND to_id=$2 AND liked', [to, req.user.id]));
    if (match) pushTo(to, { type: 'match', user: await publicUser(req.user) });
    res.json({ match, user: match ? await publicUser(target) : undefined });
  });

  app.get('/api/matches', auth, async (req, res) => {
    const rows = await db.all(`
      SELECT u.* FROM users u
      JOIN swipes a ON a.from_id=$1 AND a.to_id=u.id AND a.liked
      JOIN swipes b ON b.from_id=u.id AND b.to_id=$1 AND b.liked
      WHERE NOT u.banned
        AND NOT EXISTS (SELECT 1 FROM blocks k WHERE (k.blocker_id=$1 AND k.blocked_id=u.id) OR (k.blocker_id=u.id AND k.blocked_id=$1))
      ORDER BY GREATEST(a.created_at, b.created_at) DESC`, [req.user.id]);
    res.json(await Promise.all(rows.map(publicUser)));
  });

  app.get('/api/chats', auth, async (req, res) => {
    const rows = await db.all(`
      SELECT u.*,
        last_msg.text AS last_message,
        last_msg.created_at AS last_message_at,
        (SELECT COUNT(*)::int FROM messages unread WHERE unread.from_id=u.id AND unread.to_id=$1 AND unread.read_at IS NULL) AS unread_count
      FROM users u
      JOIN swipes a ON a.from_id=$1 AND a.to_id=u.id AND a.liked
      JOIN swipes b ON b.from_id=u.id AND b.to_id=$1 AND b.liked
      LEFT JOIN LATERAL (
        SELECT text, created_at FROM messages
        WHERE (from_id=$1 AND to_id=u.id) OR (from_id=u.id AND to_id=$1)
        ORDER BY id DESC LIMIT 1
      ) last_msg ON TRUE
      WHERE NOT u.banned
        AND NOT EXISTS (SELECT 1 FROM blocks k WHERE (k.blocker_id=$1 AND k.blocked_id=u.id) OR (k.blocker_id=u.id AND k.blocked_id=$1))
      ORDER BY last_msg.created_at DESC NULLS LAST, u.name
    `, [req.user.id]);
    res.json(await Promise.all(rows.map(async (u) => ({ ...(await publicUser(u)), last_message: u.last_message || '', last_message_at: u.last_message_at, unread_count: Number(u.unread_count) || 0 }))));
  });

  // ----- чат (только между взаимными симпатиями) -----
  app.get('/api/chats/:id/messages', auth, async (req, res) => {
    const other = Number(req.params.id);
    if (!Number.isInteger(other) || !(await isMatch(req.user.id, other))) return res.status(403).json({ error: 'Чат доступен только при взаимной симпатии' });
    const marked = await db.all('UPDATE messages SET read_at=now() WHERE from_id=$1 AND to_id=$2 AND read_at IS NULL RETURNING id', [other, req.user.id]);
    if (marked.length) pushTo(other, { type: 'read', peer: req.user.id, through: Math.max(...marked.map(m => Number(m.id))) });
    const read = await db.one('SELECT COALESCE(MAX(id),0)::int AS through FROM messages WHERE from_id=$1 AND to_id=$2 AND read_at IS NOT NULL', [req.user.id, other]);
    const rows = await db.all(`SELECT id, from_id, to_id, text, created_at, read_at FROM messages
      WHERE id > $3 AND ((from_id=$1 AND to_id=$2) OR (from_id=$2 AND to_id=$1)) ORDER BY id LIMIT 200`,
      [req.user.id, other, Number(req.query.after) || 0]);
    res.json({ messages: rows.map((m) => ({ ...m, mine: m.from_id === req.user.id })), readThrough: read.through });
  });

  app.get('/api/presence/:id', auth, async (req, res) => {
    const other = Number(req.params.id);
    if (!Number.isInteger(other) || !(await isMatch(req.user.id, other))) return res.status(403).json({ error: 'Нет доступа' });
    res.json({ online: (sockets.get(other)?.size || 0) > 0 });
  });

  app.post('/api/chats/:id/messages', auth, msgLimiter, async (req, res) => {
    const other = Number(req.params.id);
    const text = clean(req.body?.text, 2000);
    if (!text) return res.status(400).json({ error: 'Пустое сообщение' });
    if (!Number.isInteger(other) || !(await isMatch(req.user.id, other))) return res.status(403).json({ error: 'Чат доступен только при взаимной симпатии' });
    const m = await db.one('INSERT INTO messages (from_id,to_id,text) VALUES ($1,$2,$3) RETURNING id, from_id, text, created_at', [req.user.id, other, text]);
    pushTo(other, { type: 'message', peer: req.user.id, message: { ...m, mine: false } });
    pushTo(req.user.id, { type: 'message', peer: other, message: { ...m, mine: true } });
    res.json({ id: m.id });
  });

  // ----- безопасность -----
  app.post('/api/block', auth, async (req, res) => {
    const id = Number(req.body?.userId);
    if (!Number.isInteger(id) || id === req.user.id || !(await db.one('SELECT 1 FROM users WHERE id=$1', [id]))) return res.status(400).json({ error: 'Некорректный пользователь' });
    await db.q('INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, id]);
    res.json({ ok: true });
  });
  app.post('/api/report', auth, async (req, res) => {
    const id = Number(req.body?.userId);
    const reason = clean(req.body?.reason, 500);
    if (!Number.isInteger(id) || !reason || !(await db.one('SELECT 1 FROM users WHERE id=$1', [id]))) return res.status(400).json({ error: 'Укажите пользователя и причину' });
    await db.q('INSERT INTO reports (reporter_id, reported_id, reason) VALUES ($1,$2,$3)', [req.user.id, id, reason]);
    res.json({ ok: true });
  });

  // ----- админка -----
  app.get('/api/admin/users', auth, adminOnly, async (req, res) => {
    await db.q(`UPDATE users SET location_lat=NULL, location_lon=NULL, location_updated_at=NULL
      WHERE location_updated_at < now() - interval '2 minutes'`);
    const total = await db.one("SELECT COUNT(*)::int AS count FROM users WHERE role='user'");
    const users = await db.all(`SELECT id, email, name, birthdate, gender, city, verified, banned, profile_setup_completed, created_at,
      location_enabled,
      CASE WHEN location_enabled=TRUE AND location_updated_at > now() - interval '2 minutes' THEN location_lat ELSE NULL END AS location_lat,
      CASE WHEN location_enabled=TRUE AND location_updated_at > now() - interval '2 minutes' THEN location_lon ELSE NULL END AS location_lon,
      CASE WHEN location_enabled=TRUE AND location_updated_at > now() - interval '2 minutes' THEN location_updated_at ELSE NULL END AS location_updated_at
      FROM users WHERE role='user' ORDER BY created_at DESC LIMIT 1000`);
    res.json({ users, total: total.count });
  });

  app.get('/api/admin/locations', auth, adminOnly, async (req, res) => {
    await db.q(`UPDATE users SET location_lat=NULL, location_lon=NULL, location_updated_at=NULL
      WHERE location_updated_at < now() - interval '2 minutes'`);
    const rows = await db.all(`SELECT id, name, city, location_lat, location_lon, location_updated_at
      FROM users WHERE role='user' AND location_enabled=TRUE AND location_lat IS NOT NULL
      AND location_updated_at > now() - interval '2 minutes'
      ORDER BY location_updated_at DESC LIMIT 200`);
    res.json(rows);
  });

  app.get('/api/admin/verifications', auth, adminOnly, async (req, res) => {
    const rows = await db.all(`SELECT v.id, v.gesture, v.created_at, u.id user_id, u.name, u.birthdate
      FROM verifications v JOIN users u ON u.id=v.user_id WHERE v.status='pending' ORDER BY v.id`);
    res.json(await Promise.all(rows.map(async (r) => ({ ...r, age: ageOf(r.birthdate), photos: await photosOf(r.user_id) }))));
  });
  app.get('/api/admin/verifications/:id/selfie', auth, adminOnly, async (req, res) => {
    const v = await db.one('SELECT selfie_file FROM verifications WHERE id=$1', [Number(req.params.id) || 0]);
    if (!v?.selfie_file) return res.status(404).end();
    await sendFile(res, 'selfies', v.selfie_file, 'private, no-store');
  });
  app.post('/api/admin/verifications/:id', auth, adminOnly, async (req, res) => {
    const approve = !!req.body?.approve;
    const v = await db.one("UPDATE verifications SET status=$1, note=$2 WHERE id=$3 AND status='pending' RETURNING *",
      [approve ? 'approved' : 'rejected', clean(req.body?.note, 300), Number(req.params.id) || 0]);
    if (!v) return res.status(404).json({ error: 'Заявка не найдена' });
    if (approve) await db.q('UPDATE users SET verified=TRUE, verification_skipped=FALSE WHERE id=$1', [v.user_id]);
    if (!approve) await db.q('UPDATE users SET verified=FALSE WHERE id=$1', [v.user_id]);
    if (v.selfie_file) { await storage.remove('selfies', v.selfie_file); await db.q('UPDATE verifications SET selfie_file=NULL WHERE id=$1', [v.id]); }
    pushTo(v.user_id, { type: 'verification', status: approve ? 'approved' : 'rejected', note: v.note || '' });
    res.json({ ok: true, status: approve ? 'approved' : 'rejected' });
  });
  app.get('/api/admin/reports', auth, adminOnly, async (req, res) => {
    res.json(await db.all(`SELECT r.id, r.reason, r.created_at, r.reported_id, u.name reported_name, u.banned
      FROM reports r JOIN users u ON u.id=r.reported_id ORDER BY r.id DESC LIMIT 100`));
  });
  app.post('/api/admin/users/:id/ban', auth, adminOnly, async (req, res) => {
    const id = Number(req.params.id) || 0;
    const ban = req.body?.ban !== false;
    await db.q("UPDATE users SET banned=$1 WHERE id=$2 AND role='user'", [ban, id]);
    if (ban) dropSockets(id);
    res.json({ ok: true });
  });

  app.get('/healthz', async (req, res) => { await db.q('SELECT 1'); res.json({ ok: true }); });

  // ----- сайт -----
  app.use(express.static(path.join(__dirname, 'public')));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Не найдено' }));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Ошибка сервера' });
  });
  return app;
}

async function seedAdmin() {
  if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) return;
  const email = process.env.ADMIN_EMAIL.toLowerCase();
  if (await db.one('SELECT 1 FROM users WHERE email=$1', [email])) return;
  await db.q(`INSERT INTO users (email,password_hash,name,birthdate,gender,looking_for,role,verified)
    VALUES ($1,$2,'Модератор','1990-01-01','other','any','admin',TRUE)`, [email, await bcrypt.hash(process.env.ADMIN_PASSWORD, 10)]);
  console.log('Создан администратор', email);
}

async function start(port = process.env.PORT || 3000) {
  await db.init();
  await seedAdmin();
  const locationCleanup = setInterval(() => {
    db.q(`UPDATE users SET location_lat=NULL, location_lon=NULL, location_updated_at=NULL
      WHERE location_updated_at < now() - interval '2 minutes'`).catch((e) => console.error('Location cleanup failed:', e.message));
  }, 60000);
  locationCleanup.unref();
  const app = createApp();
  const server = http.createServer(app);
  const wss = attachWebSocket(server);
  await new Promise((r) => server.listen(port, r));
  return { server, wss, port: server.address().port, close: () => new Promise((r) => { clearInterval(locationCleanup); wss.close(); server.close(r); }) };
}

module.exports = { start, createApp };

if (require.main === module) {
  start().then((s) => console.log(`Сервер: http://localhost:${s.port}`)).catch((e) => { console.error(e); process.exit(1); });
  const stop = () => process.exit(0);
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
