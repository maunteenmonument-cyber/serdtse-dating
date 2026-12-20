'use strict';
// Безопасная вёрстка: только textContent и атрибуты, без innerHTML с данными пользователей
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
};
const $app = document.getElementById('app'), $top = document.getElementById('top'), $tabs = document.getElementById('tabs');

let token = localStorage.getItem('token');
let me = null;
let tab = 'feed';
let timer = null;
let geoWatchId = null;
let geoLastSentAt = 0;
let geoErrorShown = false;
let geoConsentReady = false;
let geoPendingPosition = null;
function sendGeoPosition(position) {
  if (!geoConsentReady || Date.now() - geoLastSentAt < 20000) return;
  geoLastSentAt = Date.now();
  api('POST', '/me/location', { lat: position.coords.latitude, lon: position.coords.longitude }).catch(() => {});
}

function startLocationTracking() {
  if (!token || geoWatchId !== null || !navigator.geolocation) return;
  geoWatchId = navigator.geolocation.watchPosition((position) => {
    const hint = document.getElementById('geo-permission-hint') || document.getElementById('onboarding-geo-hint');
    if (hint) { hint.textContent = '✓ Доступ к геолокации разрешён. Передача местоположения включена.'; hint.classList.add('success'); }
    if (!geoConsentReady) { geoPendingPosition = position; return; }
    sendGeoPosition(position);
  }, (error) => {
    const hint = document.getElementById('geo-permission-hint') || document.getElementById('onboarding-geo-hint');
    if (hint) { hint.hidden = false; hint.textContent = error.code === 1 ? 'Доступ не разрешён. Если передумали, измените разрешение геолокации в настройках сайта в браузере.' : 'Не удалось определить местоположение. Проверьте настройки устройства и попробуйте снова.'; hint.classList.add('error'); }
    if (!geoErrorShown) {
      geoErrorShown = true;
      toast(error.code === 1 ? 'Разрешите геолокацию в настройках браузера, если хотите делиться местоположением.' : 'Не удалось получить геолокацию.');
    }
  }, { enableHighAccuracy: false, maximumAge: 30000, timeout: 15000 });
}
function stopLocationTracking() {
  if (geoWatchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(geoWatchId);
  geoWatchId = null;
  geoLastSentAt = 0;
  geoConsentReady = false;
  geoPendingPosition = null;
}

async function api(method, url, body, isForm) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body && !isForm) headers['Content-Type'] = 'application/json';
  const r = await fetch('/api' + url, { method, headers, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && token) { logout(); throw new Error('Войдите снова'); }
  if (!r.ok) throw new Error(data.error || 'Ошибка');
  return data;
}
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}
function logout() { stopLocationTracking(); if (token) api('POST', '/me/location/consent', { enabled: false }).catch(() => {}); localStorage.removeItem('token'); token = null; me = null; stopTimer(); closeWS(); render(); }

// ---------- WebSocket: сообщения и совпадения в реальном времени ----------
let ws = null, wsRetry = 0, onChatEvent = null;
function connectWS() {
  if (!token || ws) return;
  const sock = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws = sock;
  sock.onopen = () => sock.send(JSON.stringify({ type: 'auth', token }));
  sock.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'ready') wsRetry = 0;
    if (ev.type === 'match') toast('Взаимная симпатия с ' + ev.user.name + '! 💕');
    if (ev.type === 'verification') toast(ev.status === 'approved' ? 'Верификация одобрена! ✓' : 'Верификация отклонена. Откройте вкладку «Проверка» для подробностей.');
    if (ev.type === 'message') { if (!(onChatEvent && onChatEvent(ev)) && !ev.message.mine) toast('Новое сообщение 💬'); }
    if (ev.type === 'read' && onChatEvent) onChatEvent(ev);
  };
  sock.onclose = () => { ws = null; if (token) setTimeout(connectWS, Math.min(30000, 1000 * 2 ** wsRetry++)); };
}
function closeWS() { const s = ws; ws = null; if (s) { s.onclose = null; s.close(); } }
function stopTimer() { if (timer) clearInterval(timer); timer = null; onChatEvent = null; }
const run = async (fn, errEl) => { try { await fn(); } catch (e) { if (errEl) errEl.textContent = e.message; else toast(e.message); } };

// ---------- вход / регистрация ----------
function authScreen() {
  let mode = 'login';
  const box = h('div');
  const draw = () => {
    const err = h('div', { class: 'err' });
    const f = {};
    const inp = (k, label, type = 'text', extra = {}) => (f[k] = h('input', { type, ...extra }), [h('label', {}, label), f[k]]);
    const sel = (k, label, opts) => (f[k] = h('select', {}, opts.map(([v, t]) => h('option', { value: v }, t))), [h('label', {}, label), f[k]]);
    box.replaceChildren(h('div', { class: 'card' },
      h('h2', {}, mode === 'login' ? 'Вход' : 'Регистрация'),
      inp('email', 'Email', 'email', { autocomplete: 'email' }),
      inp('password', 'Пароль (от 8 символов)', 'password', { autocomplete: mode === 'login' ? 'current-password' : 'new-password' }),
      mode === 'register' && [
        inp('name', 'Имя'),
        inp('birthdate', 'Дата рождения (18+)', 'date'),
        sel('gender', 'Ваш пол', [['male', 'Мужчина'], ['female', 'Женщина'], ['other', 'Другое']]),
        sel('looking_for', 'Кого ищете', [['female', 'Женщин'], ['male', 'Мужчин'], ['any', 'Всех']]),
        (f.consent = h('input', { type: 'checkbox', style: 'width:auto;margin-right:8px' }), null),
        h('label', { style: 'display:flex;align-items:flex-start;font-size:13px;color:#444' }, f.consent,
          h('span', {}, 'Мне исполнилось 18 лет. Я принимаю ', h('a', { href: '/terms.html', target: '_blank' }, 'пользовательское соглашение'),
            ' и даю согласие на обработку персональных данных согласно ', h('a', { href: '/privacy.html', target: '_blank' }, 'политике конфиденциальности'), '.')),
      ],
      err,
      h('button', { class: 'btn', onclick: () => run(async () => {
        const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, k === 'consent' ? el.checked : el.value]));
        const r = await api('POST', '/auth/' + mode, body);
        if (mode === 'register') {
          // После регистрации просим пользователя войти через обычную форму входа.
          mode = 'login';
          draw();
          const message = box.querySelector('.err');
          if (message) message.textContent = 'Аккаунт создан. Теперь войдите, используя свой email и пароль.';
          return;
        }
        token = r.token;
        localStorage.setItem('token', token);
        me = r.user;
        tab = 'profile';
        await render();       }, err) }, mode === 'login' ? 'Войти' : 'Создать аккаунт'),
      mode === 'login' && h('button', { class: 'btn sec', onclick: () => run(async () => {
        const email = f.email.value.trim();
        if (!email) { err.textContent = 'Сначала укажите email'; return; }
        await api('POST', '/auth/forgot-password', { email });
        err.textContent = 'Если аккаунт существует, письмо для восстановления отправлено.';
      }, err) }, 'Забыли пароль?'),
      h('button', { class: 'btn sec', onclick: () => { mode = mode === 'login' ? 'register' : 'login'; draw(); } },
        mode === 'login' ? 'Нет аккаунта? Регистрация' : 'Уже есть аккаунт? Войти'),
    ));
  };
  draw();
  return box;
}

// ---------- первое заполнение анкеты после входа ----------
async function onboardingScreen() {
  me = await api('GET', '/me');
  const name = h('input', { value: me.name || '', maxlength: 40, autocomplete: 'name', placeholder: 'Как к вам обращаться?' });
  const city = h('input', { value: me.city || '', maxlength: 60, autocomplete: 'address-level2', placeholder: 'Например, Берлин' });
  const bio = h('textarea', { maxlength: 1000, placeholder: 'Ваши интересы, увлечения и что вы ищете…' }, me.bio || '');
  const look = h('select', {}, [['female', 'Женщин'], ['male', 'Мужчин'], ['any', 'Всех']].map(([v,t]) => h('option', { value:v, selected:v===me.looking_for?'selected':false }, t)));
  const locale = h('select', {}, [['ru','Русский'],['en','English'],['de','Deutsch'],['uk','Українська'],['es','Español'],['fr','Français']].map(([v,t]) => h('option', { value:v, selected:v===(me.locale||'ru')?'selected':false }, t)));
  const error = h('div', { class:'err' });
  const hint = h('div', { id:'onboarding-geo-hint', class:'geo-permission-hint', hidden:true }, 'Сейчас браузер спросит разрешение на геолокацию. Нажмите «Разрешить», если хотите поделиться своим текущим местоположением.');
  const geoButton = h('button', { class:'btn sec', type:'button', onclick: () => {
    if (!navigator.geolocation) { hint.hidden=false; hint.textContent='Этот браузер не поддерживает геолокацию. Вы можете указать город вручную.'; hint.classList.add('error'); return; }
    hint.hidden=false; hint.classList.remove('success','error');
    hint.textContent='Запрос браузера открыт. Нажмите «Разрешить». Геолокация необязательна; город можно указать вручную.';
    geoErrorShown=false; geoConsentReady=false; startLocationTracking();
    api('POST','/me/location/consent',{enabled:true}).then(async()=>{
      geoConsentReady=true;
      if (geoPendingPosition) { sendGeoPosition(geoPendingPosition); geoPendingPosition=null; }
      me=await api('GET','/me');
    }).catch((e)=>{ hint.textContent='Не удалось включить передачу геолокации: '+e.message; hint.classList.add('error'); stopLocationTracking(); });
  } }, me.location_enabled ? 'Геолокация уже включена' : 'Определить местоположение');
  if (me.location_enabled) { hint.hidden=false; hint.textContent='Передача геолокации уже включена. При необходимости её можно отключить в профиле.'; hint.classList.add('success'); }
  return h('div',{class:'card onboarding-card'},
    h('div',{class:'onboarding-mark'},'❤'),
    h('h2',{},'Давайте заполним вашу анкету'),
    h('p',{class:'muted'},'Укажите город и немного расскажите о себе — так людям будет проще найти вас и начать знакомство. Эти данные можно изменить позже в профиле.'),
    h('label',{},'Ваше имя'),name,
    h('label',{},'Город проживания'),city,
    h('label',{},'О себе'),bio,
    h('label',{},'Кого вы ищете'),look,
    h('label',{},'Язык интерфейса'),locale,
    h('section',{class:'onboarding-location'},
      h('h3',{},'Разрешить доступ к геолокации?'),
      h('p',{class:'muted'},'Это необязательно. Если согласитесь, сайт сможет обновлять ваше текущее местоположение, пока вы пользуетесь сайтом. Доступ к координатам есть только у администратора; история маршрутов не сохраняется. Вы можете отключить передачу в любой момент.'),
      hint,geoButton),
    error,
    h('button',{class:'btn',onclick:()=>run(async()=>{
      if(!city.value.trim()) throw new Error('Укажите город или нажмите «Позже» и заполните анкету в профиле.');
      await api('PUT','/me',{name:name.value,city:city.value.trim(),bio:bio.value,looking_for:look.value,locale:locale.value});
      me=await api('GET','/me'); tab='feed'; toast('Анкета сохранена. Добро пожаловать!'); await render();
    },error)},'Сохранить анкету и продолжить'),
    h('button',{class:'btn sec',onclick:()=>run(async()=>{ await api('PUT','/me',{name:name.value,city:city.value,bio:bio.value,looking_for:look.value,locale:locale.value}); me=await api('GET','/me'); tab='feed'; await render(); },error)},'Позже — заполнить в профиле'));
}

// ---------- профиль ----------
async function profileScreen() {
  me = await api('GET', '/me');
  const err = h('div', { class: 'err' });
  const name = h('input', { value: me.name, maxlength: 40, autocomplete: 'name' });
  const city = h('input', { value: me.city || '', maxlength: 60, placeholder: 'Например, Берлин' });
  const bio = h('textarea', { maxlength: 1000, placeholder: 'Расскажите о себе: чем увлекаетесь, как любите проводить свободное время, что вас вдохновляет…' }, me.bio || '');
  const bioHint = h('div', { class: 'muted bio-hint' }, 'Подсказка: добавьте пару предложений о своих интересах, характере и о том, какое знакомство ищете.');
  const locale = h('select', {}, [
    ['en', '🇬🇧 English'], ['ru', '🇷🇺 Русский'], ['uk', '🇺🇦 Українська'],
    ['de', '🇩🇪 Deutsch'], ['es', '🇪🇸 Español'], ['fr', '🇫🇷 Français']
  ].map(([v, t]) => h('option', { value: v, selected: v === (me.locale || 'en') ? 'selected' : false }, t)));
  const look = h('select', {}, [['female', 'Женщин'], ['male', 'Мужчин'], ['any', 'Всех']].map(([v, t]) => h('option', { value: v, selected: v === me.looking_for ? 'selected' : false }, t)));
  const photoInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', style: 'display:none', onchange: (e) => run(async () => {
    const file = e.target.files[0]; if (!file) return;
    const fd = new FormData(); fd.append('photo', file);
    await api('POST', '/me/photos', fd, true); render();
  }, err) });
  const photos = h('div', { class: 'photos' },
    me.photos.map((p) => h('div', { class: 'ph' }, h('img', { src: p.url, alt: '' }),
      h('button', { title: 'Удалить фото', onclick: () => run(async () => { await api('DELETE', '/me/photos/' + p.id); render(); }) }, '×'))),
    me.photos.length < 6 && h('button', { class: 'photo-add', type: 'button', onclick: () => photoInput.click(), 'aria-label': 'Добавить фото' }, h('span', {}, '+'), h('small', {}, 'Добавить')));
  const emailCard = !me.email_verified && h('div', { class: 'card notice-card' },
    h('b', {}, 'Подтвердите email'),
    h('p', {}, 'Подтверждение почты необходимо, чтобы пользоваться анкетами и чатами.'),
    h('button', { class: 'btn sec', onclick: () => run(async () => {
      await api('POST', '/auth/resend-verification', {});
      toast('Если отправка настроена, письмо уже отправлено.');
    }) }, 'Отправить письмо подтверждения'));
  return h('div', { class: 'profile-settings' },
    h('div', { class: 'card' },
      h('div', { class: 'profile-heading' }, h('div', {}, h('h2', {}, 'Моя анкета'), h('p', { class: 'muted' }, 'Расскажите о себе, чтобы вас было легче узнать.')),
        h('span', { class: 'badge ' + (me.verified ? '' : 'warn') }, me.verified ? '✓ Проверен' : 'Не проверен')),
      h('label', {}, 'Фотографии · до 6'), photos, photoInput,
      h('label', {}, 'Имя'), name,
      h('label', {}, 'Город'), city,
      h('label', {}, 'О себе'), bio, bioHint,
      h('label', {}, 'Кого ищете'), look,
      h('label', {}, 'Язык интерфейса'), locale,
      emailCard,
      h('div', { class: 'card location-consent' },
        h('h3', {}, 'Передача геолокации'),
        h('p', { class: 'muted' }, 'По вашему желанию сайт может получать ваше местоположение, пока вы находитесь на сайте. Точные координаты и время обновления будут доступны только администратору. История перемещений не сохраняется.'),
        h('p', { class: 'muted' }, me.location_enabled ? 'Передача включена. Браузер также должен разрешить доступ к геолокации.' : 'Передача выключена. Без вашего согласия координаты не собираются.'),
        h('div', { id: 'geo-permission-hint', class: 'geo-permission-hint', hidden: true }, 'Сейчас появится запрос браузера. Нажмите «Разрешить», чтобы делиться геолокацией.'), 
        h('button', { class: 'btn ' + (me.location_enabled ? 'red' : 'sec'), onclick: () => {
          if (me.location_enabled) {
            run(async () => {
              stopLocationTracking();
              await api('POST', '/me/location/consent', { enabled: false });
              me = await api('GET', '/me');
              toast('Передача геолокации отключена');
              render();
            });
            return;
          }
          if (!navigator.geolocation) { toast('Этот браузер не поддерживает геолокацию'); return; }
          const hint = document.getElementById('geo-permission-hint');
          hint.hidden = false;
          hint.classList.remove('success', 'error');
          hint.textContent = 'Сейчас появится запрос браузера. Нажмите «Разрешить», чтобы делиться геолокацией.';
          geoErrorShown = false;
          geoConsentReady = false;
          // Вызов выполняется прямо в обработчике нажатия, чтобы браузер показал свой системный запрос.
          startLocationTracking();
          api('POST', '/me/location/consent', { enabled: true }).then(async () => {
            geoConsentReady = true;
            if (geoPendingPosition) { sendGeoPosition(geoPendingPosition); geoPendingPosition = null; }
            me = await api('GET', '/me');
          }).catch((e) => {
            hint.textContent = 'Не удалось включить передачу: ' + e.message;
            hint.classList.add('error');
            stopLocationTracking();
          });
        } }, me.location_enabled ? 'Отключить геолокацию' : 'Разрешить передачу геолокации')),
      err,
      h('button', { class: 'btn', onclick: () => run(async () => {
        await api('PUT', '/me', { name: name.value, city: city.value, bio: bio.value, looking_for: look.value, locale: locale.value });
        me = await api('GET', '/me');
        toast('Анкета сохранена');
      }, err) }, 'Сохранить анкету')),
    h('div', { class: 'card verification-teaser' },
      h('div', { class: 'verification-icon' }, '✓'),
      h('div', {}, h('b', {}, 'Верификация профиля'), h('p', { class: 'muted' }, me.verified ? 'Ваш профиль прошёл проверку.' : 'Подтвердите, что на фото именно вы. Это необязательно.')),
      h('button', { class: 'btn sec', onclick: () => { tab = 'verification'; render(); } }, me.verified ? 'Посмотреть статус' : 'Перейти к верификации')),
    h('button', { class: 'btn sec', onclick: logout }, 'Выйти'),
    h('p', { class: 'muted legal-links' }, h('a', { href: '/privacy.html', target: '_blank' }, 'Политика конфиденциальности'), ' · ', h('a', { href: '/terms.html', target: '_blank' }, 'Соглашение')),
    h('button', { class: 'btn red', onclick: () => run(async () => {
      if (!confirm('Удалить аккаунт навсегда? Анкета, фото, переписки и симпатии будут стёрты без возможности восстановления.')) return;
      const password = prompt('Для подтверждения введите пароль:');
      if (!password) return;
      await api('DELETE', '/me', { password });
      toast('Аккаунт удалён'); logout();
    }) }, 'Удалить аккаунт'));
}

async function verificationScreen() {
  me = await api('GET', '/me');
  if (me.verified) return h('div', { class: 'card verification-page' },
    h('div', { class: 'verification-icon success' }, '✓'),
    h('h2', {}, 'Профиль подтверждён'),
    h('p', {}, 'Модератор одобрил вашу заявку. В анкете отображается отметка о верификации.'),
    h('button', { class: 'btn sec', onclick: () => { tab = 'profile'; render(); } }, 'Вернуться в профиль'));
  if (me.verification_skipped) return h('div', { class: 'card verification-page' },
    h('h2', {}, 'Верификация профиля'),
    h('p', { class: 'muted' }, 'Вы пока пропустили проверку. Её можно пройти в любое время.'),
    h('button', { class: 'btn', onclick: () => run(async () => { await api('POST', '/me/verification/restart', {}); me.verification_skipped = false; render(); }) }, 'Продолжить верификацию'));
  const ver = await api('GET', '/me/verification');
  const statusText = ver.status === 'pending'
    ? 'Заявка отправлена и ожидает проверки. Обычно результат появится здесь после решения модератора.'
    : ver.status === 'rejected'
      ? 'Модератор отклонил заявку. Ознакомьтесь с причиной ниже и при желании отправьте новую фотографию.'
      : 'Сделайте селфи с указанным жестом и отправьте его модератору.';
  const card = h('div', { class: 'card verification-page' },
    h('div', { class: 'verification-icon' }, '✓'),
    h('h2', {}, 'Подтверждение профиля'),
    h('p', { class: 'muted' }, 'Верификация помогает другим участникам убедиться, что фотографии принадлежат вам. Она добровольная и не заменяет подтверждение email.'),
    h('ol', { class: 'steps' },
      h('li', {}, h('b', {}, 'Добавьте фотографию в анкету'), h('span', {}, 'Для проверки в профиле должно быть хотя бы одно фото.')),
      h('li', {}, h('b', {}, 'Посмотрите задание'), h('span', {}, 'Сделайте селфи с указанным жестом, чтобы модератор мог сравнить его с фото анкеты.')),
      h('li', {}, h('b', {}, 'Отправьте селфи'), h('span', {}, 'Селфи доступно только модератору и удаляется после принятия решения.')),
      h('li', {}, h('b', {}, 'Получите результат'), h('span', {}, 'Результат проверки и комментарий появятся в этой вкладке.'))),
    h('div', { class: 'gesture' }, statusText),
    ver.status === 'rejected' && h('div', { class: 'notice-card card' }, h('b', {}, 'Причина отказа'), h('p', {}, ver.note || 'Модератор не оставил комментарий.')),
    ver.status === 'awaiting' && h('div', {}, h('h3', {}, 'Ваше задание'), h('div', { class: 'gesture' }, ver.gesture),
      h('label', {}, 'Селфи для проверки'), h('input', { id: 'verification-selfie', type: 'file', accept: 'image/jpeg,image/png,image/webp', capture: 'user' })),
    h('div', { class: 'err', id: 'verification-error' }),
    ver.status === 'awaiting' && h('button', { class: 'btn', onclick: () => run(async () => {
      const file = document.getElementById('verification-selfie')?.files?.[0];
      if (!file) throw new Error('Сначала сделайте или выберите селфи.');
      if (!me.photos?.length) throw new Error('Сначала добавьте хотя бы одно фото в профиль.');
      const fd = new FormData(); fd.append('selfie', file);
      await api('POST', '/me/verification', fd, true);
      toast('Селфи отправлено на проверку'); render();
    }, document.getElementById('verification-error')) }, 'Отправить на проверку'),
    ver.status === 'rejected' && h('button', { class: 'btn', onclick: () => run(async () => { await api('POST', '/me/verification/restart', {}); render(); }) }, 'Подать заявку повторно'),
    ver.status === 'pending' && h('p', { class: 'muted' }, 'Ожидайте решения — мы покажем его здесь.'),
    h('button', { class: 'btn sec', onclick: () => { tab = 'profile'; render(); } }, 'Назад в профиль'));
  if (ver.status === 'pending') return card;
  return h('div', {}, card,
    h('p', { class: 'muted verification-skip' }, 'Верификация добровольная. Вы можете пользоваться сервисом и без неё.'),
    h('button', { class: 'btn sec', onclick: () => run(async () => { await api('POST', '/me/verification/skip', {}); me.verification_skipped = true; toast('Верификация пропущена'); render(); }) }, 'Пропустить верификацию'));
}
function verificationCard(ver) {
  const err = h('div', { class: 'err' });
  const skip = () => run(async () => { await api('POST', '/me/verification/skip', {}); me.verification_skipped = true; toast('Верификация пропущена'); render(); }, err);
  if (ver.status === 'pending') return h('div', { class: 'card' }, h('h3', {}, 'Верификация (необязательно)'), h('p', {}, 'Заявка на проверке. Вы можете продолжать пользоваться приложением без ожидания.'), h('button', { class: 'btn sec', onclick: skip }, 'Продолжить без верификации'));
  const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', capture: 'user' });
  return h('div', { class: 'card' },
    h('h3', {}, 'Верификация (необязательно)'),
    h('p', { class: 'muted' }, 'Верификация помогает другим участникам убедиться, что на фото именно вы. Её можно пройти сейчас или пропустить и пользоваться приложением без неё.'),
    h('div', { class: 'gesture' }, ver.gesture),
    ver.note && h('p', { class: 'err' }, 'Прошлая заявка отклонена: ' + ver.note),
    h('p', { class: 'muted' }, 'Селфи видит только модератор и удаляется сразу после проверки. В анкете должно быть минимум одно фото.'),
    file, err,
    h('button', { class: 'btn', onclick: () => run(async () => {
      if (!file.files[0]) throw new Error('Выберите селфи');
      const fd = new FormData(); fd.append('selfie', file.files[0]);
      await api('POST', '/me/verification', fd, true); toast('Отправлено на проверку'); render();
    }, err) }, 'Отправить на проверку'),
    h('button', { class: 'btn sec', onclick: skip }, 'Пропустить верификацию'));
}

// ---------- лента ----------
let queue = [];
let feedFilters = { minAge: '', maxAge: '', city: '' };
async function feedScreen() {
  const box = h('div');
  const ageOptions = (emptyLabel) => [['', emptyLabel], ...Array.from({ length: 82 }, (_, i) => [String(i + 18), String(i + 18) + ' лет'])];
  const minAge = h('select', {}, ageOptions('Любой возраст').map(([v, label]) => h('option', { value: v, selected: v === feedFilters.minAge ? 'selected' : false }, label)));
  const maxAge = h('select', {}, ageOptions('Без ограничения').map(([v, label]) => h('option', { value: v, selected: v === feedFilters.maxAge ? 'selected' : false }, label)));
  const city = h('input', { value: feedFilters.city, maxlength: 60, placeholder: 'Например, Берлин' });
  const loadQueue = async () => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(feedFilters)) if (v) q.set(k, v);
    const query = q.toString();
    queue = await api('GET', '/feed' + (query ? '?' + query : ''));
  };
  const applyFilters = async () => {
    feedFilters = { minAge: minAge.value, maxAge: maxAge.value, city: city.value.trim() };
    queue = [];
    await loadQueue();
    show();
  };
  if (!queue.length) await loadQueue();
  const show = () => {
    const u = queue[0];
    if (!u) return box.replaceChildren(
      h('div', { class: 'card feed-filter' }, h('h3', {}, 'Фильтры анкет'),
        h('label', {}, 'Возраст от'), minAge, h('label', {}, 'Возраст до'), maxAge,
        h('label', {}, 'Город'), city,
        h('button', { class: 'btn', onclick: () => run(applyFilters) }, 'Применить фильтры')),
      h('div', { class: 'card empty-state' }, h('h2', {}, 'Подходящих анкет пока нет'),
        h('p', { class: 'muted' }, 'Измените фильтры или попробуйте позже.'),
        h('button', { class: 'btn sec', onclick: () => { feedFilters = { minAge: '', maxAge: '', city: '' }; queue = []; render(); } }, 'Сбросить фильтры'),
        h('button', { class: 'btn sec', onclick: () => run(async () => { queue = []; await loadQueue(); show(); }) }, 'Обновить')));
    const main = h('img', { class: 'main', src: u.photos[0]?.url, alt: '' });
    let swiping = false;
    const act = (like) => run(async () => {
      if (swiping) return;
      swiping = true;
      const buttons = box.querySelectorAll('.actions button');
      buttons.forEach(b => { b.disabled = true; });
      try {
      const r = await api('POST', '/swipe', { userId: u.id, like });
      queue.shift();
      if (r.match) {
        toast('Взаимная симпатия с ' + u.name + '! 💕');
        if (r.user) { chatScreen(r.user); return; }
      }
      show();
      } finally {
        swiping = false;
        buttons.forEach(b => { b.disabled = false; });
      }
    });
    box.replaceChildren(
      h('div', { class: 'card feed-filter' }, h('details', {}, h('summary', {}, 'Фильтры анкет'),
        h('label', {}, 'Возраст от'), minAge, h('label', {}, 'Возраст до'), maxAge,
        h('label', {}, 'Город'), city,
        h('button', { class: 'btn', onclick: () => run(applyFilters) }, 'Применить'))),
      h('div', { class: 'profile' }, main,
        u.photos.length > 1 && h('div', { class: 'thumbs', style: 'padding-top:10px' }, u.photos.map((p) => h('img', { src: p.url, alt: '', onclick: () => { main.src = p.url; } }))),
        h('div', { class: 'info' },
          h('h3', {}, `${u.name}, ${u.age}`, u.verified ? h('span', { class: 'badge' }, '✓') : h('span', { class: 'badge warn' }, 'не проверен')),
          h('div', { class: 'muted' }, u.city || ''), h('p', {}, u.bio || ''),
          h('div', { class: 'muted' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); reportDialog(u, () => { queue.shift(); show(); }); } }, 'Пожаловаться / заблокировать')))),
      h('div', { class: 'actions' }, h('button', { onclick: () => act(false), title: 'Пропустить', 'aria-label': 'Пропустить анкету' }, '✖️'), h('button', { onclick: () => act(true), title: 'Нравится', 'aria-label': 'Поставить лайк' }, '❤️')));
  };
  show();
  return box;
}
async function nearbyScreen() {
  const [list, profile] = await Promise.all([api('GET', '/nearby'), api('GET', '/me')]);
  const box = h('div', { class: 'matches-page' },
    h('div', { class: 'section-heading' }, h('h2', {}, 'Люди рядом'), h('p', { class: 'muted' }, 'Анкеты людей, которые отдельно разрешили показываться в поиске по городу или поблизости. Точные координаты никому не показываются.')),
    h('div', { class: 'card nearby-optin' },
      h('b', {}, 'Показывать мою анкету в разделе «Рядом»'),
      h('p', { class: 'muted' }, 'Это отдельное согласие, не связанное с передачей координат администратору. Вы можете отключить его в любой момент.'),
      h('button', { class: 'btn ' + (profile.nearby_visible ? 'red' : 'sec'), onclick: () => run(async () => { await api('POST', '/me/nearby/consent', { enabled: !profile.nearby_visible }); tab='nearby'; await render(); }) }, profile.nearby_visible ? 'Не показывать мою анкету' : 'Разрешить показывать мою анкету')),
    !list.length && h('div', { class: 'card empty-state' }, h('h3', {}, 'Пока никого не найдено'), h('p', { class: 'muted' }, 'Здесь появятся люди, которые включили показ анкеты в разделе «Рядом» и находятся в вашем городе или поблизости.')),
    h('div', { class: 'match-list' }, list.map((u) => h('div', { class: 'card match-card' },
      h('img', { src: u.photos[0]?.url || '', alt: '', class: 'match-avatar' }),
      h('div', { class: 'match-details' }, h('b', {}, u.name), h('div', { class: 'muted' }, [u.age, u.city, u.distance_label].filter(Boolean).join(' · '))),
      h('button', { class: 'btn match-open', onclick: () => run(async () => { const r=await api('POST','/swipe',{userId:u.id,like:true}); toast(r.match ? 'Взаимная симпатия! Откройте чаты.' : 'Лайк отправлен'); if(r.match) tab='chats'; await render(); }) }, '❤️ Нравится')))));
  return box;
}
function reportDialog(u, done) {
  const reason = prompt('Причина жалобы (оставьте пустым, чтобы только заблокировать):');
  if (reason === null) return;
  run(async () => {
    if (reason.trim()) await api('POST', '/report', { userId: u.id, reason });
    await api('POST', '/block', { userId: u.id });
    toast('Пользователь заблокирован'); done();
  });
}

// ---------- совпадения и чат ----------
async function matchesScreen() {
  const list = await api('GET', '/matches');
  return h('div', { class: 'matches-page' },
    h('div', { class: 'section-heading' }, h('h2', {}, 'Взаимные симпатии'), h('p', { class: 'muted' }, 'Здесь находятся люди, которым вы тоже понравились.')),
    !list.length && h('div', { class: 'card empty-state' }, h('div', { class: 'empty-icon' }, '♡'), h('h3', {}, 'Пока нет совпадений'), h('p', { class: 'muted' }, 'Продолжайте знакомиться — взаимные симпатии появятся здесь.')),
    h('div', { class: 'match-list' }, list.map((u) => h('div', { class: 'card match-card' },
      h('img', { src: u.photos[0]?.url || '', alt: '', class: 'match-avatar' }),
      h('div', { class: 'match-details' }, h('b', {}, u.name), h('div', { class: 'muted' }, [u.age, u.city].filter(Boolean).join(' · '))),
      h('button', { class: 'btn match-open', onclick: () => chatScreen(u) }, 'Написать')))));
}
async function chatsScreen() {
  const list = await api('GET', '/chats');
  return h('div', { class: 'matches-page' },
    h('div', { class: 'section-heading' }, h('h2', {}, 'Мои чаты'), h('p', { class: 'muted' }, 'Переписки с пользователями, с которыми у вас взаимная симпатия.')),
    !list.length && h('div', { class: 'card empty-state' }, h('div', { class: 'empty-icon' }, '💬'), h('h3', {}, 'Пока нет переписок'), h('p', { class: 'muted' }, 'Чтобы начать общение, поставьте лайк анкете. Когда симпатия будет взаимной, чат появится здесь.')),
    h('div', { class: 'match-list' }, list.map((u) => h('button', { class: 'card chat-list-item', onclick: () => chatScreen(u) },
      h('img', { src: u.photos[0]?.url || '', alt: '', class: 'match-avatar' }),
      h('span', { class: 'match-details' }, h('b', {}, u.name), h('span', { class: 'muted' }, [u.age, u.city].filter(Boolean).join(' · ')), h('span', { class: 'chat-preview' }, u.last_message || 'Начните переписку')),
      u.unread_count > 0 ? h('span', { class: 'chat-unread' }, String(u.unread_count)) : null))));
}
function chatScreen(u) {
  stopTimer();
  let last = 0;
  let sending = false;
  let readThrough = 0;
  const presence = h('span', { class: 'muted' }, 'Проверяем статус…');
  const box = h('div', { class: 'chat' });
  const error = h('div', { class: 'err chat-error', role: 'status' });
  const input = h('input', { placeholder: 'Напишите сообщение…', maxlength: 2000, autocomplete: 'off' });
  const sendButton = h('button', { class: 'btn send-button', onclick: send }, '➤');
  const add = (m) => {
    if (!m || !Number.isFinite(Number(m.id)) || Number(m.id) <= last) return;
    last = Number(m.id);
    const bubble = h('div', { class: 'msg' + (m.mine ? ' me' : '') }, m.text);
    bubble.dataset.messageId = String(m.id);
    if (m.mine && Number(m.id) <= readThrough) bubble.append(h('small', { class: 'read-status' }, 'Прочитано'));
    box.querySelector('.chat-empty')?.remove();
    box.append(bubble);
    box.scrollTop = box.scrollHeight;
  };
  const poll = async () => {
    try {
      const result = await api('GET', `/chats/${u.id}/messages?after=${last}`);
      readThrough = Math.max(readThrough, Number(result.readThrough) || 0);
      result.messages.forEach(add);
      box.querySelectorAll('.msg.me').forEach((el) => {
        const id = Number(el.dataset.messageId);
        if (id && id <= readThrough && !el.querySelector('.read-status')) el.append(h('small', { class: 'read-status' }, 'Прочитано'));
      });
      const p = await api('GET', `/presence/${u.id}`);
      presence.textContent = p.online ? '● В сети' : 'Не в сети';
      if (!result.messages.length && !last && !box.children.length) box.replaceChildren(h('div', { class: 'chat-empty' }, 'Это начало вашей переписки. Поздоровайтесь!'));
    } catch (e) {
      error.textContent = e.message;
    }
  };
  onChatEvent = (ev) => {
    if (Number(ev.peer) !== Number(u.id)) return false;
    if (ev.type === 'read') {
      readThrough = Math.max(readThrough, Number(ev.through) || 0);
      box.querySelectorAll('.msg.me').forEach((el) => {
        const id = Number(el.dataset.messageId);
        if (id && id <= readThrough && !el.querySelector('.read-status')) el.append(h('small', { class: 'read-status' }, 'Прочитано'));
      });
      return true;
    }
    add(ev.message);
    return true;
  };
  async function send() {
    if (sending) return;
    const t = input.value.trim();
    if (!t) return;
    sending = true; sendButton.disabled = true; error.textContent = '';
    try {
      const result = await api('POST', `/chats/${u.id}/messages`, { text: t });
      input.value = '';
      await poll();
      if (!result?.id) error.textContent = 'Сообщение отправлено, но сервер не вернул подтверждение.';
    } catch (e) {
      error.textContent = e.message;
    } finally {
      sending = false; sendButton.disabled = false; input.focus();
    }
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  $app.replaceChildren(h('div', { class: 'card chat-card' },
    h('div', { class: 'chat-header' }, h('button', { class: 'chat-back', onclick: () => { stopTimer(); render(); } }, '‹'),
      h('img', { src: u.photos[0]?.url || '', alt: '', class: 'chat-avatar' }),
      h('div', {}, h('b', {}, u.name), presence)),
    box, error,
    h('div', { class: 'sendrow' }, input, sendButton),
    h('p', { class: 'muted chat-safety' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); reportDialog(u, () => { stopTimer(); render(); }); } }, 'Пожаловаться / заблокировать'))));
  poll();
  timer = setInterval(poll, 12000);
}
// ---------- админка ----------
async function adminScreen() {
  const [list, reports, locations, accountData] = await Promise.all([api('GET', '/admin/verifications'), api('GET', '/admin/reports'), api('GET', '/admin/locations'), api('GET', '/admin/users')]);
  const accounts = accountData.users || [];
  const box = h('div', {}, h('div', { class: 'section-heading' }, h('h2', {}, 'Панель модератора'), h('p', { class: 'muted' }, 'Доступ только для администратора. Пароли пользователей не отображаются.')),
    h('h2', {}, 'Все зарегистрированные пользователи (' + (accountData.total ?? accounts.length) + ')'),
    h('p', { class: 'muted' }, 'Показаны последние ' + accounts.length + ' аккаунтов. Email можно скопировать; пароли недоступны даже администратору.'));
  for (const u of accounts) {
    box.append(h('div', { class: 'card admin-user-card' },
      h('div', { class: 'profile-heading' }, h('b', {}, (u.name || 'Без имени') + ' · #' + u.id),
        h('span', { class: 'badge ' + (u.banned ? 'warn' : 'ok') }, u.banned ? 'Заблокирован' : 'Активен')),
      h('p', {}, 'Email: ' + (u.email || 'не указан')),
      h('p', { class: 'muted' }, 'Город: ' + (u.city || 'не указан') + ' · Регистрация: ' + (u.created_at ? new Date(u.created_at).toLocaleString() : 'неизвестно')),
      h('p', { class: 'muted' }, 'Геолокация: ' + (!u.location_enabled ? 'доступ не разрешён' : (u.location_lat != null && u.location_lon != null ? 'доступ разрешён, координаты обновлены ' + new Date(u.location_updated_at).toLocaleString() : 'доступ разрешён, актуальных координат сейчас нет'))),
      u.location_lat != null && u.location_lon != null ? h('a', { href: 'https://www.google.com/maps?q=' + encodeURIComponent(u.location_lat + ',' + u.location_lon), target: '_blank', rel: 'noopener noreferrer' }, 'Открыть местоположение на карте') : null,
      h('p', { class: 'muted' }, 'Верификация: ' + (u.verified ? 'подтверждена' : 'не пройдена') + ' · Профиль: ' + (u.profile_setup_completed ? 'заполнен' : 'не завершён'))));
  }
  box.append(h('h2', {}, 'Заявки на верификацию (' + list.length + ')'));
  if (!list.length) box.append(h('div', { class: 'card empty-state' }, h('div', { class: 'empty-icon' }, '✓'), h('h3', {}, 'Новых заявок нет'), h('p', { class: 'muted' }, 'Когда пользователь отправит селфи, заявка появится здесь.')));
  for (const v of list) {
    const img = h('img', { class: 'selfie', alt: 'Селфи для проверки' });
    fetch(`/api/admin/verifications/${v.id}/selfie`, { headers: { Authorization: 'Bearer ' + token } })
      .then(async (r) => { if (!r.ok) throw new Error('Фото недоступно'); return r.blob(); })
      .then((b) => { img.src = URL.createObjectURL(b); })
      .catch(() => { img.alt = 'Не удалось загрузить селфи'; });
    const note = h('textarea', { placeholder: 'Обязательно укажите причину, если отклоняете заявку', maxlength: 300, rows: 2 });
    const actionsError = h('div', { class: 'err' });
    const decide = (approve) => run(async () => {
      if (!approve && !note.value.trim()) throw new Error('Укажите причину отказа, чтобы пользователь понимал, что исправить.');
      await api('POST', '/admin/verifications/' + v.id, { approve, note: note.value.trim() });
      toast(approve ? 'Заявка одобрена' : 'Заявка отклонена; пользователь увидит причину');
      render();
    }, actionsError);
    box.append(h('div', { class: 'card moderation-card' },
      h('div', { class: 'profile-heading' }, h('b', {}, `${v.name}, ${v.age}`), h('span', { class: 'badge warn' }, 'Ожидает')),
      h('p', { class: 'muted' }, 'Заявка №' + v.id + (v.created_at ? ' · ' + new Date(v.created_at).toLocaleString() : '')),
      h('div', { class: 'gesture' }, 'Задание: ' + v.gesture),
      h('b', {}, 'Селфи пользователя'), img,
      h('b', {}, 'Сравнение с фотографиями анкеты'),
      h('div', { class: 'photos' }, v.photos.map((p) => h('div', { class: 'ph' }, h('img', { src: p.url, alt: 'Фото анкеты' })))),
      h('label', {}, 'Комментарий модератора'), note, actionsError,
      h('button', { class: 'btn', onclick: () => decide(true) }, 'Одобрить верификацию'),
      h('button', { class: 'btn red', onclick: () => decide(false) }, 'Отклонить заявку')));
  }
  box.append(h('h2', {}, 'Геолокация пользователей (' + locations.length + ')'),
    h('p', { class: 'muted' }, 'Показываются только пользователи, которые сами включили передачу геолокации и обновляли её в последние 2 минуты. История маршрутов не ведётся.'),
    locations.length ? null : h('div', { class: 'card empty-state' }, 'Сейчас нет активных пользователей с разрешённой геолокацией.'));
  for (const loc of locations) {
    const mapUrl = 'https://www.google.com/maps?q=' + encodeURIComponent(loc.location_lat + ',' + loc.location_lon);
    box.append(h('div', { class: 'card location-admin-card' },
      h('b', {}, loc.name + (loc.city ? ' · ' + loc.city : '')),
      h('p', { class: 'muted' }, 'Обновлено: ' + new Date(loc.location_updated_at).toLocaleString()),
      h('p', {}, Number(loc.location_lat).toFixed(5) + ', ' + Number(loc.location_lon).toFixed(5)),
      h('a', { href: mapUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Открыть на карте')));
  }
  box.append(h('h2', {}, 'Жалобы (' + reports.length + ')'));
  if (!reports.length) box.append(h('p', { class: 'muted' }, 'Новых жалоб нет.'));
  for (const r of reports) {
    box.append(h('div', { class: 'card' }, h('b', {}, `${r.reported_name} (#${r.reported_id})`), r.banned ? h('span', { class: 'badge warn' }, 'забанен') : null, h('p', {}, r.reason),
      h('button', { class: 'btn ' + (r.banned ? 'sec' : 'red'), onclick: () => run(async () => { await api('POST', `/admin/users/${r.reported_id}/ban`, { ban: !r.banned }); render(); }) }, r.banned ? 'Разбанить' : 'Забанить')));
  }
  return box;
}
// ---------- каркас ----------
async function render() {
  stopTimer();
  $top.replaceChildren(h('span', {}, '❤ Сердце'), token ? h('button', { onclick: logout }, 'Выйти') : null);
  if (!token) { $tabs.replaceChildren(); $app.replaceChildren(authScreen()); return; }
  try {
    if (!me) me = await api('GET', '/me');
    if (me.role !== 'admin' && me.location_enabled) { geoConsentReady = true; startLocationTracking(); }
    else if (!me.location_enabled) stopLocationTracking();
    connectWS();
    if (me.role !== 'admin' && !me.profile_setup_completed) {
      $tabs.replaceChildren();
      $app.replaceChildren(await onboardingScreen());
      return;
    }
    const tabs = me.role === 'admin' ? [['admin', '🛡', 'Модерация']] : [['feed', '♥', 'Анкеты'], ['nearby', '⌖', 'Рядом'], ['matches', '♡', 'Симпатии'], ['chats', '▤', 'Чаты'], ['verification', '✓', 'Проверка'], ['profile', '●', 'Профиль']];
    if (!tabs.some(([k]) => k === tab)) tab = tabs[0][0];
    $tabs.replaceChildren(...tabs.map(([k, symbol, label]) => h('button', { class: 'nav-item' + (tab === k ? ' on' : ''), onclick: () => { tab = k; render(); }, 'aria-label': label }, h('span', { class: 'nav-icon' }, symbol), h('span', { class: 'nav-label' }, label))));
    const screens = { feed: feedScreen, nearby: nearbyScreen, matches: matchesScreen, chats: chatsScreen, verification: verificationScreen, profile: profileScreen, admin: adminScreen };
    $app.replaceChildren(await screens[tab]());
  } catch (e) { if (token) $app.replaceChildren(h('div', { class: 'card err' }, e.message)); }
}
async function handleAuthLink() {
  const params = new URLSearchParams(location.search);
  const verifyToken = params.get('verify');
  const resetToken = params.get('reset');
  if (verifyToken) {
    try {
      await api('POST', '/auth/verify-email', { token: verifyToken });
      history.replaceState({}, '', location.pathname);
      toast('Email подтверждён. Теперь войдите заново.');
    } catch (e) { toast(e.message); }
  } else if (resetToken) {
    const password = prompt('Введите новый пароль (не менее 10 символов):');
    if (password) {
      try {
        await api('POST', '/auth/reset-password', { token: resetToken, password });
        history.replaceState({}, '', location.pathname);
        toast('Пароль изменён. Войдите с новым паролем.');
      } catch (e) { toast(e.message); }
    }
  }
}
handleAuthLink().finally(() => render());
