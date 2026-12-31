'use strict';
// 들어오기, 화면 바꾸기, 바로바로 알림 받기
let tab, socket, wait = 500;
// 모아가 15초마다 살아 있다는 말(beat)을 보냄(Hub.cs의 Every). 두 번을 놓치고도 10초를 더 기다린 40초면 끊긴 것으로 침. 예전 모아는 보내지 않으므로 한 번 들은 다음에만 따짐
let heardAt = 0, beats = false, quietLimit = 40000;
let patience = 8000; // 다시 이을 때 답을 기다리는 동안. 소리 없이 죽은 줄로 물으면 답이 영영 오지 않음

function show(name) {
  tab = localStorage.tab = name;
  for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== name;
  for (const button of $('rail').querySelectorAll('[data-tab]')) button.ariaCurrent = button.dataset.tab === name ? 'page' : null;
  $('rail').dataset.at = name;
  if (name === 'chat') { drawTop(); if (!landed) land(); else if (near) bottom(); markRead(); }
  if (name === 'files') safely(loadFiles)();
  if (name === 'board') enterNews();
  if (name === 'people') safely(drawPeople)();
}
$('rail').addEventListener('click', event => {
  const name = event.target.closest('[data-tab]')?.dataset.tab;
  if (!name) return;
  if (name === tab) document.body.classList.add('listing');
  show(name);
  drawRooms();
});
$('me').onclick = () => {
  const name = el('input', { value: state.me.name, maxLength: 30, required: true, autocomplete: 'off' }), email = el('input', { type: 'email', value: state.me.email ?? '', maxLength: 254, required: true, autocomplete: 'off' });
  return sheet({ title: '나', ok: '바꾸기', body: [el('label', { className: 'field' }, '다른 사람에게 보이는 이름', name),
    el('label', { className: 'field' }, '이메일', email, el('small', {}, '다른 기기에서 들어올 때와 새 소식을 받을 때 씁니다. 모아 주인에게만 보입니다.'))],
    work: async () => { await api('PUT', '/api/me', { name: name.value.trim(), email: email.value.trim() }); localStorage.mail = email.value.trim(); await refresh(); } });
};

// ── 상태 ──
let chain = Promise.resolve(), held, asking, turn = 0;
const watching = new Set([lookVoice, lookNews]); // 상태가 바뀔 때마다 부를 것
/** 지금 상태를 새로 받음. 받는 사이에 길이 끊겼으면, 이미 한 일이 안 된 것처럼 보이지 않게 잠깐 기다려 이어진 다음 다시 받음. */
async function refresh() {
  for (const end = Date.now() + 8000; ;) {
    const mine = turn;
    try { return await load(30000); } catch (error) {
      if (error.status && !cutOff(error.status)) throw error;
      while (state && mine === turn && Date.now() < end) await new Promise(done => setTimeout(done, 200)); // 다시 잇기 시작할 때까지
      if (!state || Date.now() >= end) throw error;
    }
  }
}
/** 받는 동안 온 알림은 잠깐 쥐고 있다가 그 위에 얹음. within: 물을 때마다 기다리는 동안 */
function load(within) {
  const mine = turn;
  return chain = chain.catch(() => { }).then(async () => {
    if (mine !== turn) throw new Error('다시 잇는 중입니다. 잠시 뒤에 다시 해 주세요.');
    const stop = asking = new AbortController();
    let timer;
    // 하나라도 죽은 줄에 걸리면 뒤의 것을 모두 막으므로, 물을 때마다 때를 새로 재고 다시 이을 때는 함께 버림.
    const limit = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), within); return stop.signal; };
    try { await redraw(limit); } finally { clearTimeout(timer); }
  });
}
async function redraw(limit) {
  held = [];
  try {
    state = await api('GET', '/api/state', undefined, limit());
  } finally {
    const late = held;
    held = undefined;
    if (state) late.forEach(happened);
  }
  $('me').replaceChildren(face(state.me));
  $('me').title = `${state.me.name} (이름과 이메일 바꾸기)`;
  drawRooms();
  if (room && !here()) {
    const lost = room;
    room = undefined;
    try { await openRoom(state.rooms[0].id, true, limit); } catch (error) { room ??= lost; throw error; } // 다음에 다시 엶
  }
  else if (room) { drawTop(); drawTalk(); }
  for (const look of watching) look();
  drawKnocks();
  stayAwake();
  if (tab === 'people') await drawPeople(limit());
}
let soonTimer;
const soon = () => { clearTimeout(soonTimer); soonTimer = setTimeout(safely(async () => {
  try { await refresh(); } catch (error) { if (error.status || socket?.readyState === 1) throw error; } // 끊겨 있으면 띠가 알려 주고, 이어질 때 새로 받음
}), 80); };

function happened(event) {
  if (held) return held.push(event);
  switch (event.type) {
    case 'message': safely(arrived)(event.message); break;
    case 'change': changed(event.message); break;
    case 'read': wasRead(event); break;
    case 'typing': heard(event); break;
    case 'files': filesChanged(); break;
    case 'board': newsChanged(event); break;
    case 'talk': talked(event); break;
    case 'voice': voiced(event); break;
    case 'beat': beats = true; break;
    default: soon(); // rooms, people
  }
}

// ── 이어 두기 ──
let offlineTimer, missed = 0;
let retry;
async function connect() {
  retry = undefined;
  const again = () => {
    offlineTimer ??= setTimeout(() => { $('offline').hidden = false; }, 1200);
    if (!state) return;
    if (++missed > 3) follow().catch(() => { }); // 주소가 바뀌었는지 봄
    retry = setTimeout(connect, wait);
    wait = Math.min(wait * 1.7, 12000);
  };
  // 웹소켓은 거절당한 까닭을 알려 주지 않으므로, 내보내졌는지는 이것으로 앎.
  // 처음에는 짧게, 거듭 안 되면 길이 느린 것으로 보고 넉넉히 기다림.
  const within = missed < 4 ? patience : Math.max(patience, 30000);
  let ticket = '';
  // 죽은 줄로 물어 둔 것이 앞을 막고 있으면 새로 물을 수 없으므로 버림.
  turn++;
  asking?.abort();
  // 브라우저는 한 곳에 줄을 여섯까지 쥐고 있다가 다시 씀. 끊긴 적이 있으면 나머지 다섯도 함께 써 보아, 죽었으면 한꺼번에 버리고 다음에는 새 줄로 묻게 함.
  if (missed) for (let i = 0; i < 5; i++) reach('/api/state', { method: 'HEAD', signal: AbortSignal.timeout(within) }).catch(() => { });
  try { await load(within); if (roof()) ticket = `?ticket=${(await api('POST', '/api/ticket', undefined, AbortSignal.timeout(within))).ticket}`; } catch { return again(); }
  beats = false;
  const mine = socket = new WebSocket(`${(roof() || location.origin).replace(/^http/, 'ws')}/api/live${ticket}`);
  setTimeout(() => { if (mine.readyState === 0) mine.close(); }, within); // 닫으면 onclose가 다시 이음
  mine.onopen = safely(async () => {
    let refused;
    tellShown();
    // 끊긴 사이에 온 것은 여기서 메움. 처음 이을 때도 마찬가지.
    try {
      await load(within);
      await catchUp(within);
    } catch (error) {
      if (socket !== mine || mine.readyState !== 1) return; // 그사이 또 끊겼음. 다시 잇기는 onclose가 맡음
      if (!error.status || cutOff(error.status)) {
        mine.onmessage = mine.onclose = null; // 이어졌는데 메우지 못했으면 빠진 글이 생기므로 처음부터 다시
        mine.close();
        return again();
      }
      refused = error; // 길은 이어져 있고 모아가 거절한 것이므로 끊긴 것으로 보이지 않게 함
    }
    wait = 500;
    missed = 0;
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    $('offline').hidden = true;
    if (refused) throw refused;
    if (tab === 'files') await loadFiles();
    if (tab === 'board') await newsAgain();
  });
  mine.binaryType = 'arraybuffer';
  mine.onmessage = event => { heardAt = Date.now(); typeof event.data === 'string' ? happened(JSON.parse(event.data)) : carried(event.data); };
  mine.onclose = again;
}
/** 끊겼다는 말 없이 죽은 연결을 버리고 새로 이음. */
function relink() {
  const dead = socket;
  dead.onmessage = dead.onclose = null;
  dead.close();
  missed ||= 1;
  offlineTimer ??= setTimeout(() => { $('offline').hidden = false; }, 1200);
  connect();
}
const quiet = long => beats && socket?.readyState === 1 && Date.now() - heardAt > long;
setInterval(() => { if (quiet(quietLimit)) relink(); }, 1000);
/** 끊긴 채로 다시 열거나 인터넷이 돌아오면 기다리지 않고 바로 이음. */
function hurry() {
  wait = 500;
  if (document.hidden) return;
  if (!retry) {
    // 이어져 있는 듯해도 오래 못 들었으면 살펴봄. 멈춰 있던 동안 온 것은 바로 들어오므로 잠깐이면 앎.
    const mine = socket, since = heardAt;
    if (quiet(20000)) // 15초마다 오는 말을 한 번 놓친 것
       setTimeout(() => { if (socket === mine && mine.readyState === 1 && heardAt === since) relink(); }, 3000);
    return;
  }
  clearTimeout(retry);
  missed = Math.max(missed, 3);
  connect();
}
addEventListener('online', hurry);
addEventListener('visibilitychange', hurry);

// ── 문 ──
/** form: 이름과 이메일을 물을지. code가 있으면 초대받은 사람, 없으면 이메일로 다시 들어오는 사람. */
function door(title, text, { form, code, email } = {}) {
  $('app').hidden = true;
  $('door').hidden = false;
  $('door-wait').hidden = $('door-rest').hidden = true;
  $('door-title').textContent = title;
  $('door-text').textContent = text;
  $('door-form').hidden = !form;
  drawDoorWays(code);
  if (!form) return;
  $('door-name').hidden = document.querySelector('[for=door-name]').hidden = !code;
  $('door-name').required = !!code;
  $('door-mail').hidden = document.querySelector('[for=door-mail]').hidden = !!email;
  $('door-mail').required = !email;
  if (!code) $('door-mail').value = localStorage.mail ?? '';
  $(code ? 'door-name' : 'door-mail').focus();
  $('door-form').onsubmit = event => {
    event.preventDefault();
    safely(async () => {
      const mail = $('door-mail').value.trim();
      if (!code) return await knock(mail);
      if (!$('door-name').value.trim()) return;
      await api('POST', '/api/join', { code, name: $('door-name').value.trim(), email: mail });
      localStorage.removeItem('way');
      localStorage.mail = email ?? mail;
      history.replaceState(null, '', '/');
      $('notice').hidden = true;
      await inside();
    })();
  };
}
const byMail = why => door('이메일로 들어가기', `${why ? `${why} ` : ''}전에 쓰던 이메일이나 초대받은 이메일을 적으면 모아 주인에게 물어보고 들어갑니다.`, { form: true });
let knocking;
/** 주인에게 들어가도 되는지 묻고, 들일 때까지 기다림. */
async function knock(email) {
  const { id, number } = await api('POST', '/api/knock', { email, was: localStorage.knock });
  localStorage.knock = id; // 다시 물을 때 앞의 물음을 갈음함
  localStorage.mail = email;
  $('notice').hidden = true;
  door('주인에게 물어보고 있습니다', '모아 주인이 들이면 이 화면이 저절로 열립니다. 이 화면을 닫지 마세요.');
  $('door-wait').hidden = false;
  $('door-number').textContent = number;
  const mine = knocking = id, until = Date.now() + 6e5;
  while (knocking === mine) {
    await new Promise(done => setTimeout(done, 1500));
    let code;
    try { ({ code } = await api('GET', `/api/knock/${id}`)); } catch (error) { if (error.status === 403) return byMail(error.message); }
    if (code) { knocking = undefined; return await enter(code); }
    if (Date.now() > until) return byMail('주인이 아직 보지 못했습니다. 다시 물어볼 수 있습니다.');
  }
}
function leave() {
  state = undefined;
  endTalk();
  endVoice();
  dropNews();
  newsList = undefined;
  closeNews();
  room = undefined;
  socket?.close();
  byMail('모아에서 나왔습니다.');
}
async function inside() {
  state = await api('GET', '/api/state');
  $('door').hidden = true;
  $('app').hidden = false;
  if (innerWidth < 761) document.body.classList.add('listing');
  await openRoom(localStorage.room, true);
  lookNews();
  show(['chat', canBoard() && 'board', 'files', 'people'].includes(localStorage.tab) ? localStorage.tab : 'chat');
  stayAwake();
  connect();
  learnWay().catch(() => { }); // 못 해도 지금 쓰는 데는 지장 없음
  fromNotice();
  greetPhone();
}
/** 알림을 눌러 열린 화면이면 그 방으로 감. */
function fromNotice() {
  if (!location.hash.startsWith('#room=')) return;
  const id = location.hash.slice(6);
  history.replaceState(null, '', '/');
  openFromNotice(id);
}
async function enter(code) {
  const asked = new URLSearchParams(location.hash.slice(1)), pass = asked.get('back');
  code ??= asked.get('join');
  let why;
  if (ipad) return door('아이폰이나 맥에서 열어 주세요', '모아는 아이폰과 맥에서만 씁니다.');
  if (pass && asApp && (roof() || mine().pass === pass)) history.replaceState(null, '', '/'); // 앱은 켤 때마다 이 표가 든 주소로 열림
  else if (pass) { // 전에 쓰던 주소에서 따라오거나, 홈 화면의 앱을 처음 켬
    // 받아들여진 다음에만 이 기기의 표로 적음. 남이 보낸 주소에 남의 표가 적혀 있을 수 있음.
    const { moved } = await api('POST', '/api/back', { pass, own: asApp }).catch(error => ({ moved: error.status ? false : undefined }));
    if (moved) localStorage.way = JSON.stringify({ pass });
    if (moved !== undefined) history.replaceState(null, '', '/'); // 닿지 않았으면 그대로 두었다가 다시 함
  }
  if (code) {
    try {
      const { needName, owner, email } = await api('POST', '/api/join', { code });
      if (needName) return door('모아에 오신 것을 환영합니다', owner ? '이름과 이메일만 적으면 클라우드에 이어집니다. 다른 사람은 내가 불러야만 들어올 수 있습니다.'
        : '함께 쓰는 사람에게 보일 이름을 적어 주세요.', { form: true, code, email });
      localStorage.removeItem('way'); // 이 기기에서 전에 들어온 사람의 표는 버림
    } catch (error) { why = error; }
    history.replaceState(null, '', '/');
  }
  try {
    await inside();
  } catch (error) {
    if (error.status === 401 && asApp && !roof() && mine().pass && (await api('POST', '/api/back', { pass: mine().pass, own: true }).catch(() => ({}))).moved) return await inside();
    if (error.status === 401) byMail(why?.message);
    else if (atHome) door('모아를 열지 못했습니다', why?.message ?? error.message);
    else await waitForMac();
  }
}
addEventListener('hashchange', () => { if (/^#(join|back)=/.test(location.hash)) enter(); else if (state) fromNotice(); });

// 창에서 부름: 알림을 누르면 그 방을 엶. 방이 없으면 들어오려는 사람을 알린 것.
const openFromNotice = safely(async id => {
  const news = /^board:(\d+)$/.exec(id ?? ''); // 소식 알림이면 그 글을 엶
  if (news) { if (canBoard()) { show('board'); await openNews(+news[1]); } return; }
  show(id ? 'chat' : 'people');
  if (id) await openRoom(id);
});

function find() {
  const box = $({ chat: 'find-chat', files: 'find-file' }[tab] ?? 'find-chat');
  if (tab === 'people') show('chat');
  box.focus();
  box.select();
}
// 맥 창에는 제목 줄이 따로 없으므로 위쪽 빈 곳을 잡고 창을 옮기게 함.
if (mac) for (const [kind, order] of [['mousedown', 'drag'], ['dblclick', 'zoom']])
  addEventListener(kind, event => { if (event.button === 0 && event.target.closest('.top, #rail, #dock, .look header') && !event.target.closest('button, input, label, a')) native(order); });
addEventListener('keydown', event => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || !state || document.querySelector('dialog[open]')) return;
  const name = { 1: 'chat', 2: canBoard() && 'board', 3: 'files', 4: 'people' }[event.key];
  if (name) show(name);
  else if (event.key === 'f') find();
  else if (event.key === 'n' && tab === 'board') $('news-new').click();
  else if (event.key === 'n' && tab === 'chat') $('new-chat').click();
  else return;
  event.preventDefault();
});
// 화면 밖에 떨어뜨린 파일이 창을 갈아 치우지 않게.
for (const kind of ['dragover', 'drop']) addEventListener(kind, event => { if (!event.defaultPrevented && [...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
// 날이 바뀌면 '오늘', '어제'를 다시 적음.
let today = new Date().toDateString();
setInterval(() => { if (state && today !== (today = new Date().toDateString())) { flow.had.clear(); drawTalk(); drawRooms(); } }, 60000);
enter();
