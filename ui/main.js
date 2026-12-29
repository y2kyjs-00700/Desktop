'use strict';
// 들어오기, 화면 바꾸기, 바로바로 알림 받기
let tab, socket, wait = 500;

function show(name) {
  tab = localStorage.tab = name;
  for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== name;
  for (const button of $('rail').querySelectorAll('[data-tab]')) button.ariaCurrent = button.dataset.tab === name ? 'page' : null;
  $('rail').dataset.at = name;
  if (name === 'chat') { drawTop(); if (!landed) land(); else if (near) bottom(); markRead(); }
  if (name === 'files') safely(loadFiles)();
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
let chain = Promise.resolve(), held;
const watching = new Set([lookVoice]); // 상태가 바뀔 때마다 부를 것
/** 지금 상태를 새로 받음. 받는 동안 온 알림은 잠깐 쥐고 있다가 그 위에 얹음. */
function refresh() {
  return chain = chain.catch(() => { }).then(async () => {
    held = [];
    try {
      state = await api('GET', '/api/state');
    } finally {
      const late = held;
      held = undefined;
      if (state) late.forEach(happened);
    }
    $('me').replaceChildren(face(state.me));
    $('me').title = `${state.me.name} (이름과 이메일 바꾸기)`;
    drawRooms();
    if (room && !here()) { room = undefined; await openRoom(state.rooms[0].id, true); }
    else if (room) { drawTop(); drawTalk(); }
    for (const look of watching) look();
    drawKnocks();
    stayAwake();
    if (tab === 'people') await drawPeople();
  });
}
let soonTimer;
const soon = () => { clearTimeout(soonTimer); soonTimer = setTimeout(safely(refresh), 80); };

function happened(event) {
  if (held) return held.push(event);
  switch (event.type) {
    case 'message': safely(arrived)(event.message); break;
    case 'change': changed(event.message); break;
    case 'read': wasRead(event); break;
    case 'typing': heard(event); break;
    case 'files': filesChanged(); break;
    case 'talk': talked(event); break;
    case 'voice': voiced(event); break;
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
  let ticket = '';
  try { await refresh(); if (roof()) ticket = `?ticket=${(await api('POST', '/api/ticket')).ticket}`; } catch { return again(); }
  const mine = socket = new WebSocket(`${(roof() || location.origin).replace(/^http/, 'ws')}/api/live${ticket}`);
  mine.onopen = safely(async () => {
    wait = 500;
    missed = 0;
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    $('offline').hidden = true;
    tellShown();
    // 끊긴 사이에 온 것은 여기서 메움. 처음 이을 때도 마찬가지.
    await refresh();
    await catchUp();
    if (tab === 'files') await loadFiles();
  });
  mine.binaryType = 'arraybuffer';
  mine.onmessage = event => typeof event.data === 'string' ? happened(JSON.parse(event.data)) : carried(event.data);
  mine.onclose = again;
}
/** 끊긴 채로 다시 열거나 인터넷이 돌아오면 기다리지 않고 바로 이음. */
function hurry() {
  wait = 500;
  if (!retry || document.hidden) return;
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
  const { id, number } = await api('POST', '/api/knock', { email });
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
  show(['chat', 'files', 'people'].includes(localStorage.tab) ? localStorage.tab : 'chat');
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
const openFromNotice = safely(async id => { show(id ? 'chat' : 'people'); if (id) await openRoom(id); });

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
  const name = { 1: 'chat', 2: 'files', 3: 'people' }[event.key];
  if (name) show(name);
  else if (event.key === 'f') find();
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
