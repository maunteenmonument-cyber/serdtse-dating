// Мобильный клиент «Сердце» (Expo / React Native). Использует тот же API, что и сайт.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, FlatList, Image, KeyboardAvoidingView, Linking, Platform, SafeAreaView, ScrollView,
  StatusBar, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as SecureStore from 'expo-secure-store';

// Адрес вашего сервера. Для эмулятора Android: http://10.0.2.2:3000, для телефона в одной Wi-Fi сети: http://IP-компьютера:3000
// В продакшене используйте только https://
// Set EXPO_PUBLIC_API_URL for a physical device / production build.
export const API_URL = process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:3000';

const PINK = '#e8467c';
let TOKEN = null;

// Шина событий реального времени (WebSocket): экраны подписываются через wsListeners
const wsListeners = new Set();

async function api(method, url, body, isForm) {
  const headers = {};
  if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;
  if (body && !isForm) headers['Content-Type'] = 'application/json';
  const r = await fetch(API_URL + '/api' + url, { method, headers, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Ошибка'), { status: r.status });
  return data;
}
const photoUrl = (p) => (p ? API_URL + p.url : undefined);
const fail = (e) => Alert.alert('Ошибка', e.message);

function imageForm(field, asset) {
  const fd = new FormData();
  const ext = (asset.uri.split('.').pop() || 'jpg').toLowerCase();
  fd.append(field, { uri: asset.uri, name: `${field}.${ext}`, type: asset.mimeType || `image/${ext === 'jpg' ? 'jpeg' : ext}` });
  return fd;
}

// ---------- мелкие компоненты ----------
const Btn = ({ title, onPress, style, secondary, danger }) => (
  <TouchableOpacity onPress={onPress} style={[s.btn, secondary && s.btnSec, danger && { backgroundColor: '#c62828' }, style]}>
    <Text style={[s.btnText, secondary && { color: '#333' }]}>{title}</Text>
  </TouchableOpacity>
);
const Field = ({ label, ...p }) => (
  <View><Text style={s.label}>{label}</Text><TextInput style={s.input} autoCapitalize="none" {...p} /></View>
);
const Choice = ({ label, value, options, onChange }) => (
  <View>
    <Text style={s.label}>{label}</Text>
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {options.map(([v, t]) => (
        <TouchableOpacity key={v} onPress={() => onChange(v)} style={[s.chip, value === v && s.chipOn]}>
          <Text style={{ color: value === v ? '#fff' : '#333' }}>{t}</Text>
        </TouchableOpacity>
      ))}
    </View>
  </View>
);

// ---------- вход / регистрация ----------
function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState('login');
  const [f, setF] = useState({ email: '', password: '', name: '', birthdate: '', gender: 'male', looking_for: 'female' });
  const [consent, setConsent] = useState(false);
  const set = (k) => (v) => setF((p) => ({ ...p, [k]: v }));
  const submit = async () => {
    try {
      const r = await api('POST', '/auth/' + mode, mode === 'register' ? { ...f, consent } : f);
      onAuth(r.token);
    } catch (e) { fail(e); }
  };
  return (
    <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
      <Text style={s.h1}>❤ Сердце</Text>
      <Field label="Email" keyboardType="email-address" value={f.email} onChangeText={set('email')} />
      <Field label="Пароль (от 8 символов)" secureTextEntry value={f.password} onChangeText={set('password')} />
      {mode === 'register' && (
        <>
          <Field label="Имя" value={f.name} onChangeText={set('name')} autoCapitalize="words" />
          <Field label="Дата рождения (ГГГГ-ММ-ДД), только 18+" placeholder="1995-05-20" value={f.birthdate} onChangeText={set('birthdate')} />
          <Choice label="Ваш пол" value={f.gender} onChange={set('gender')} options={[['male', 'Мужчина'], ['female', 'Женщина'], ['other', 'Другое']]} />
          <Choice label="Кого ищете" value={f.looking_for} onChange={set('looking_for')} options={[['female', 'Женщин'], ['male', 'Мужчин'], ['any', 'Всех']]} />
          <TouchableOpacity style={{ flexDirection: 'row', gap: 10, marginTop: 14, alignItems: 'flex-start' }} onPress={() => setConsent(!consent)}>
            <Text style={{ fontSize: 22 }}>{consent ? '☑️' : '⬜'}</Text>
            <Text style={{ flex: 1, color: '#444' }}>
              Мне исполнилось 18 лет. Я принимаю{' '}
              <Text style={s.link} onPress={() => Linking.openURL(API_URL + '/terms.html')}>пользовательское соглашение</Text>
              {' '}и даю согласие на обработку персональных данных согласно{' '}
              <Text style={s.link} onPress={() => Linking.openURL(API_URL + '/privacy.html')}>политике конфиденциальности</Text>.
            </Text>
          </TouchableOpacity>
        </>
      )}
      <Btn title={mode === 'login' ? 'Войти' : 'Создать аккаунт'} onPress={submit} />
      <Btn secondary title={mode === 'login' ? 'Нет аккаунта? Регистрация' : 'Уже есть аккаунт? Войти'} onPress={() => setMode(mode === 'login' ? 'register' : 'login')} />
    </ScrollView>
  );
}

// ---------- профиль + верификация ----------
function DeleteAccount({ onDeleted }) {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  if (!open) return <Btn danger title="Удалить аккаунт" onPress={() => setOpen(true)} />;
  const go = () => Alert.alert('Удалить аккаунт навсегда?', 'Анкета, фото, переписки и симпатии будут стёрты без возможности восстановления.', [
    { text: 'Отмена', style: 'cancel' },
    { text: 'Удалить', style: 'destructive', onPress: () => api('DELETE', '/me', { password: pw }).then(onDeleted).catch(fail) },
  ]);
  return (
    <View style={s.card}>
      <Text style={{ fontWeight: '700' }}>Подтвердите паролем</Text>
      <TextInput style={s.input} secureTextEntry placeholder="Пароль" value={pw} onChangeText={setPw} autoCapitalize="none" />
      <Btn danger title="Удалить навсегда" onPress={go} />
      <Btn secondary title="Отмена" onPress={() => { setOpen(false); setPw(''); }} />
    </View>
  );
}

function ProfileScreen({ me, reload, onLogout }) {
  const [name, setName] = useState(me.name);
  const [city, setCity] = useState(me.city || '');
  const [bio, setBio] = useState(me.bio || '');
  const [look, setLook] = useState(me.looking_for);
  const [ver, setVer] = useState(null);

  useEffect(() => { if (!me.verified) api('GET', '/me/verification').then(setVer).catch(() => {}); }, [me.verified]);

  const addPhoto = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return Alert.alert('Нужен доступ к фото');
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
    if (r.canceled) return;
    try { await api('POST', '/me/photos', imageForm('photo', r.assets[0]), true); reload(); } catch (e) { fail(e); }
  };
  const delPhoto = (id) => api('DELETE', '/me/photos/' + id).then(reload).catch(fail);
  const save = () => api('PUT', '/me', { name, city, bio, looking_for: look }).then(() => { Alert.alert('Сохранено'); reload(); }).catch(fail);
  const selfie = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return Alert.alert('Нужен доступ к камере');
    const r = await ImagePicker.launchCameraAsync({ cameraType: ImagePicker.CameraType.front, quality: 0.8 });
    if (r.canceled) return;
    try {
      await api('POST', '/me/verification', imageForm('selfie', r.assets[0]), true);
      Alert.alert('Отправлено на проверку');
      setVer({ ...ver, status: 'pending' });
    } catch (e) { fail(e); }
  };

  return (
    <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
      <Text style={s.h1}>{me.name} {me.verified ? '✅' : '⚠️ не верифицирован'}</Text>
      <Text style={s.label}>Фото (до 6)</Text>
      <View style={s.grid}>
        {me.photos.map((p) => (
          <TouchableOpacity key={p.id} onLongPress={() => Alert.alert('Удалить фото?', '', [{ text: 'Отмена' }, { text: 'Удалить', style: 'destructive', onPress: () => delPhoto(p.id) }])}>
            <Image source={{ uri: photoUrl(p) }} style={s.thumb} />
          </TouchableOpacity>
        ))}
        {me.photos.length < 6 && (
          <TouchableOpacity onPress={addPhoto} style={[s.thumb, s.addThumb]}><Text style={{ fontSize: 32, color: '#999' }}>+</Text></TouchableOpacity>
        )}
      </View>
      <Text style={s.muted}>Долгое нажатие на фото — удалить.</Text>
      <Field label="Имя" value={name} onChangeText={setName} autoCapitalize="words" />
      <Field label="Город" value={city} onChangeText={setCity} autoCapitalize="words" />
      <Field label="О себе" value={bio} onChangeText={setBio} multiline style={[s.input, { minHeight: 90 }]} />
      <Choice label="Кого ищете" value={look} onChange={setLook} options={[['female', 'Женщин'], ['male', 'Мужчин'], ['any', 'Всех']]} />
      <Btn title="Сохранить анкету" onPress={save} />

      {!me.verified && ver && (
        <View style={s.card}>
          <Text style={s.h2}>Верификация</Text>
          {ver.status === 'pending' ? (
            <Text>Заявка на проверке у модератора. Обычно до 24 часов.</Text>
          ) : (
            <>
              <Text>Сделайте селфи с жестом, чтобы подтвердить, что на фото вы:</Text>
              <Text style={s.gesture}>{ver.gesture}</Text>
              {!!ver.note && <Text style={{ color: '#c62828' }}>Прошлая заявка отклонена: {ver.note}</Text>}
              <Text style={s.muted}>Селфи видит только модератор, после проверки оно удаляется. В анкете нужно минимум одно фото.</Text>
              <Btn title="Сделать селфи и отправить" onPress={selfie} />
            </>
          )}
        </View>
      )}
      <Btn secondary title="Выйти" onPress={onLogout} />
      <Text style={[s.muted, { textAlign: 'center', marginTop: 14 }]}>
        <Text style={s.link} onPress={() => Linking.openURL(API_URL + '/privacy.html')}>Политика конфиденциальности</Text>
        {'  ·  '}
        <Text style={s.link} onPress={() => Linking.openURL(API_URL + '/terms.html')}>Соглашение</Text>
      </Text>
      <DeleteAccount onDeleted={() => { Alert.alert('Аккаунт удалён'); onLogout(); }} />
    </ScrollView>
  );
}

// ---------- лента ----------
function FeedScreen({ me }) {
  const [queue, setQueue] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(() => api('GET', '/feed').then((q) => { setQueue(q); setLoaded(true); }).catch(fail), []);
  useEffect(() => { if (me.verified) load(); }, [me.verified, load]);

  if (!me.verified) return <View style={s.pad}><Text style={s.h2}>Нужна верификация</Text><Text>Пройдите её во вкладке «Профиль», чтобы смотреть анкеты.</Text></View>;
  const u = queue[0];
  if (!u) return <View style={s.pad}><Text style={s.h2}>{loaded ? 'Анкеты закончились' : 'Загрузка…'}</Text><Btn secondary title="Обновить" onPress={load} /></View>;

  const act = async (like) => {
    try {
      const r = await api('POST', '/swipe', { userId: u.id, like });
      if (r.match) Alert.alert('Взаимная симпатия! 💕', `Вы понравились друг другу с ${u.name}`);
      setQueue((q) => q.slice(1));
    } catch (e) { fail(e); }
  };
  const report = () => Alert.prompt
    ? Alert.prompt('Пожаловаться', 'Причина (можно оставить пустой, чтобы только заблокировать)', async (reason) => {
        try { if (reason && reason.trim()) await api('POST', '/report', { userId: u.id, reason }); await api('POST', '/block', { userId: u.id }); setQueue((q) => q.slice(1)); } catch (e) { fail(e); }
      })
    : Alert.alert('Заблокировать?', u.name, [{ text: 'Отмена' }, { text: 'Заблокировать', onPress: async () => { try { await api('POST', '/block', { userId: u.id }); await api('POST', '/report', { userId: u.id, reason: 'Жалоба из приложения' }); setQueue((q) => q.slice(1)); } catch (e) { fail(e); } } }]);

  return (
    <ScrollView contentContainerStyle={s.pad}>
      <ScrollView horizontal pagingEnabled style={{ borderRadius: 16 }}>
        {u.photos.map((p) => <Image key={p.id} source={{ uri: photoUrl(p) }} style={s.bigPhoto} />)}
      </ScrollView>
      <Text style={s.h1}>{u.name}, {u.age} ✅</Text>
      {!!u.city && <Text style={s.muted}>{u.city}</Text>}
      {!!u.bio && <Text style={{ marginTop: 8 }}>{u.bio}</Text>}
      <View style={s.actions}>
        <TouchableOpacity style={s.round} onPress={() => act(false)}><Text style={{ fontSize: 30 }}>✖️</Text></TouchableOpacity>
        <TouchableOpacity style={s.round} onPress={() => act(true)}><Text style={{ fontSize: 30 }}>❤️</Text></TouchableOpacity>
      </View>
      <TouchableOpacity onPress={report}><Text style={[s.muted, { textAlign: 'center', textDecorationLine: 'underline' }]}>Пожаловаться / заблокировать</Text></TouchableOpacity>
    </ScrollView>
  );
}

// ---------- совпадения и чат ----------
function MatchesScreen({ me, openChat }) {
  const [list, setList] = useState([]);
  useEffect(() => { if (me.verified) api('GET', '/matches').then(setList).catch(fail); }, [me.verified]);
  if (!me.verified) return <View style={s.pad}><Text>Нужна верификация.</Text></View>;
  return (
    <FlatList
      contentContainerStyle={s.pad}
      data={list}
      keyExtractor={(u) => String(u.id)}
      ListHeaderComponent={<Text style={s.h2}>Взаимные симпатии</Text>}
      ListEmptyComponent={<Text style={s.muted}>Пока никого. Листайте ленту!</Text>}
      renderItem={({ item }) => (
        <TouchableOpacity style={s.row} onPress={() => openChat(item)}>
          <Image source={{ uri: photoUrl(item.photos[0]) }} style={s.avatar} />
          <View><Text style={{ fontWeight: '700' }}>{item.name}</Text><Text style={s.muted}>{item.age}{item.city ? ', ' + item.city : ''}</Text></View>
        </TouchableOpacity>
      )}
    />
  );
}

function ChatScreen({ user, onBack }) {
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState('');
  const last = useRef(0);
  const list = useRef(null);
  const poll = useCallback(() => api('GET', `/chats/${user.id}/messages?after=${last.current}`).then((ms) => {
    if (!ms.length) return;
    last.current = Math.max(last.current, ...ms.map((m) => m.id));
    setMsgs((p) => [...p, ...ms]);
  }).catch(() => {}), [user.id]);
  useEffect(() => {
    poll();
    const t = setInterval(poll, 20000); // резерв на случай обрыва WebSocket
    const onEvent = (ev) => {
      if (ev.type !== 'message' || ev.peer !== user.id) return false;
      if (ev.message.id > last.current) { last.current = ev.message.id; setMsgs((p) => [...p, ev.message]); }
      return true;
    };
    wsListeners.add(onEvent);
    return () => { clearInterval(t); wsListeners.delete(onEvent); };
  }, [poll, user.id]);
  const send = async () => {
    const t = text.trim(); if (!t) return;
    setText('');
    try { await api('POST', `/chats/${user.id}/messages`, { text: t }); poll(); } catch (e) { fail(e); }
  };
  const block = () => Alert.alert('Заблокировать?', user.name, [{ text: 'Отмена' }, { text: 'Заблокировать', style: 'destructive', onPress: () => api('POST', '/block', { userId: user.id }).then(onBack).catch(fail) }]);
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.chatHead}>
        <TouchableOpacity onPress={onBack}><Text style={{ fontSize: 22 }}>←</Text></TouchableOpacity>
        <Image source={{ uri: photoUrl(user.photos[0]) }} style={s.avatarSm} />
        <Text style={{ fontWeight: '700', flex: 1 }}>{user.name}</Text>
        <TouchableOpacity onPress={block}><Text style={s.muted}>Заблокировать</Text></TouchableOpacity>
      </View>
      <FlatList ref={list} data={msgs} keyExtractor={(m) => String(m.id)} contentContainerStyle={{ padding: 12, gap: 6 }}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
        renderItem={({ item }) => (
          <View style={[s.msg, item.mine && s.msgMe]}><Text style={{ color: item.mine ? '#fff' : '#222' }}>{item.text}</Text></View>
        )} />
      <View style={s.sendRow}>
        <TextInput style={[s.input, { flex: 1 }]} value={text} onChangeText={setText} placeholder="Сообщение…" maxLength={2000} onSubmitEditing={send} />
        <Btn title="➤" onPress={send} style={{ marginTop: 0, paddingHorizontal: 18 }} />
      </View>
    </KeyboardAvoidingView>
  );
}

// ---------- админка ----------
function AdminScreen() {
  const [list, setList] = useState([]);
  const [reports, setReports] = useState([]);
  const [selfies, setSelfies] = useState({});
  const [notes, setNotes] = useState({});
  const load = useCallback(async () => {
    try {
      const [v, r] = await Promise.all([api('GET', '/admin/verifications'), api('GET', '/admin/reports')]);
      setList(v); setReports(r);
      // селфи приватные: грузим с токеном и показываем как data-URI
      for (const it of v) {
        fetch(`${API_URL}/api/admin/verifications/${it.id}/selfie`, { headers: { Authorization: 'Bearer ' + TOKEN } })
          .then((res) => res.blob()).then((b) => { const fr = new FileReader(); fr.onload = () => setSelfies((p) => ({ ...p, [it.id]: fr.result })); fr.readAsDataURL(b); });
      }
    } catch (e) { fail(e); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const decide = (id, approve) => api('POST', '/admin/verifications/' + id, { approve, note: notes[id] || '' }).then(load).catch(fail);
  return (
    <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
      <Text style={s.h2}>Заявки ({list.length})</Text>
      {list.map((v) => (
        <View key={v.id} style={s.card}>
          <Text style={{ fontWeight: '700' }}>{v.name}, {v.age}</Text>
          <Text style={s.gesture}>Жест: {v.gesture}</Text>
          {selfies[v.id] && <Image source={{ uri: selfies[v.id] }} style={s.bigPhotoSm} />}
          <ScrollView horizontal>{v.photos.map((p) => <Image key={p.id} source={{ uri: photoUrl(p) }} style={s.thumb} />)}</ScrollView>
          <TextInput style={s.input} placeholder="Причина отказа" value={notes[v.id] || ''} onChangeText={(t) => setNotes((p) => ({ ...p, [v.id]: t }))} />
          <Btn title="Одобрить" onPress={() => decide(v.id, true)} />
          <Btn danger title="Отклонить" onPress={() => decide(v.id, false)} />
        </View>
      ))}
      <Text style={s.h2}>Жалобы</Text>
      {reports.map((r) => (
        <View key={r.id} style={s.card}>
          <Text style={{ fontWeight: '700' }}>{r.reported_name} (#{r.reported_id}) {r.banned ? '— забанен' : ''}</Text>
          <Text>{r.reason}</Text>
          <Btn danger={!r.banned} secondary={!!r.banned} title={r.banned ? 'Разбанить' : 'Забанить'}
            onPress={() => api('POST', `/admin/users/${r.reported_id}/ban`, { ban: !r.banned }).then(load).catch(fail)} />
        </View>
      ))}
    </ScrollView>
  );
}

// ---------- корень ----------
export default function App() {
  const [ready, setReady] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [me, setMe] = useState(null);
  const [tab, setTab] = useState('feed');
  const [chatUser, setChatUser] = useState(null);
  const [banner, setBanner] = useState('');

  const reload = useCallback(() => api('GET', '/me').then(setMe).catch((e) => { if (e.status === 401) logout(); }), []);
  const onAuth = async (t) => { TOKEN = t; await SecureStore.setItemAsync('token', t); setAuthed(true); await reload(); setTab('profile'); };
  const logout = async () => { TOKEN = null; await SecureStore.deleteItemAsync('token'); setAuthed(false); setMe(null); setChatUser(null); };

  useEffect(() => {
    (async () => {
      const t = await SecureStore.getItemAsync('token');
      if (t) { TOKEN = t; setAuthed(true); await reload(); }
      setReady(true);
    })();
  }, [reload]);

  // WebSocket: подключаемся после входа, при обрыве переподключаемся с нарастающей паузой
  useEffect(() => {
    if (!authed) return undefined;
    let sock = null, retry = 0, timer = null, stopped = false;
    const connect = () => {
      sock = new WebSocket(API_URL.replace(/^http/, 'ws') + '/ws');
      sock.onopen = () => sock.send(JSON.stringify({ type: 'auth', token: TOKEN }));
      sock.onmessage = (e) => {
        let ev; try { ev = JSON.parse(e.data); } catch { return; }
        if (ev.type === 'ready') retry = 0;
        const handled = [...wsListeners].some((fn) => fn(ev));
        if (handled) return;
        if (ev.type === 'match') setBanner(`Взаимная симпатия с ${ev.user.name}! 💕`);
        else if (ev.type === 'message' && !ev.message.mine) setBanner('Новое сообщение 💬');
        else return;
        setTimeout(() => setBanner(''), 3000);
      };
      sock.onclose = () => { if (!stopped) timer = setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++)); };
    };
    connect();
    return () => { stopped = true; clearTimeout(timer); sock?.close(); };
  }, [authed]);

  if (!ready) return null;
  const isAdmin = me?.role === 'admin';
  const tabs = isAdmin ? [['admin', '🛡 Модерация']] : [['feed', '🔥 Анкеты'], ['matches', '💬 Чаты'], ['profile', '👤 Профиль']];
  const current = tabs.some(([k]) => k === tab) ? tab : tabs[0][0];

  return (
    <SafeAreaView style={s.root}>
      <StatusBar barStyle="light-content" backgroundColor={PINK} />
      <View style={s.top}><Text style={s.topText}>❤ Сердце</Text></View>
      {!!banner && <View style={s.banner}><Text style={{ color: '#fff', fontWeight: '700' }}>{banner}</Text></View>}
      {!authed ? <AuthScreen onAuth={onAuth} /> : !me ? null : chatUser ? (
        <ChatScreen user={chatUser} onBack={() => setChatUser(null)} />
      ) : (
        <>
          <View style={{ flex: 1 }}>
            {current === 'feed' && <FeedScreen me={me} />}
            {current === 'matches' && <MatchesScreen me={me} openChat={setChatUser} />}
            {current === 'profile' && <ProfileScreen me={me} reload={reload} onLogout={logout} />}
            {current === 'admin' && <AdminScreen />}
          </View>
          <View style={s.tabs}>
            {tabs.map(([k, t]) => (
              <TouchableOpacity key={k} style={s.tab} onPress={() => { setTab(k); reload(); }}>
                <Text style={{ color: current === k ? PINK : '#777', fontWeight: current === k ? '700' : '400' }}>{t}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </>
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f6f3f5' },
  top: { backgroundColor: PINK, padding: 14 },
  topText: { color: '#fff', fontWeight: '700', fontSize: 18 },
  pad: { padding: 16, paddingBottom: 40 },
  h1: { fontSize: 24, fontWeight: '700', marginVertical: 8 },
  h2: { fontSize: 20, fontWeight: '700', marginVertical: 8 },
  label: { fontSize: 13, color: '#666', marginTop: 10, marginBottom: 4 },
  muted: { color: '#777', fontSize: 14, marginTop: 6 },
  input: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#ccc', borderRadius: 10, padding: 11, fontSize: 16 },
  btn: { backgroundColor: PINK, borderRadius: 12, padding: 13, alignItems: 'center', marginTop: 14 },
  btnSec: { backgroundColor: '#e6e6e6' },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
  chip: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 18, backgroundColor: '#e6e6e6' },
  chipOn: { backgroundColor: PINK },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  thumb: { width: 100, height: 130, borderRadius: 10, backgroundColor: '#ddd', marginRight: 4 },
  addThumb: { alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 14, marginTop: 14 },
  gesture: { backgroundColor: '#fff3cd', padding: 10, borderRadius: 10, fontWeight: '700', marginVertical: 8 },
  bigPhoto: { width: 340, height: 440, resizeMode: 'cover', backgroundColor: '#ddd' },
  bigPhotoSm: { width: '100%', height: 300, resizeMode: 'contain', marginVertical: 8, backgroundColor: '#eee' },
  actions: { flexDirection: 'row', justifyContent: 'center', gap: 24, marginVertical: 16 },
  round: { width: 70, height: 70, borderRadius: 35, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', elevation: 4 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderColor: '#eee' },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#ddd' },
  avatarSm: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#ddd', marginHorizontal: 10 },
  chatHead: { flexDirection: 'row', alignItems: 'center', padding: 10, backgroundColor: '#fff', borderBottomWidth: 1, borderColor: '#eee' },
  msg: { maxWidth: '78%', padding: 9, borderRadius: 14, backgroundColor: '#fff', alignSelf: 'flex-start' },
  msgMe: { backgroundColor: PINK, alignSelf: 'flex-end' },
  sendRow: { flexDirection: 'row', gap: 8, padding: 8, backgroundColor: '#fff', alignItems: 'center' },
  tabs: { flexDirection: 'row', backgroundColor: '#fff', borderTopWidth: 1, borderColor: '#ddd' },
  tab: { flex: 1, alignItems: 'center', padding: 14 },
  link: { color: PINK, textDecorationLine: 'underline' },
  banner: { backgroundColor: '#222', padding: 10, alignItems: 'center' },
});
