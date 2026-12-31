'use strict';
// 한 방 안에 대화와 파일을 합침. 대화에 보낸 것이 그대로 이 방의 파일이 되고, 이 방 사람만 봄.
let filing = false, roomShelf = [], fileKind = '', fileWords = '';
const groups = { '': ['모두', () => true], photo: ['사진과 영상', m => ['image', 'video'].includes(kindOf(m.media.name).id)], paper: ['문서', m => ['pdf', 'doc', 'sheet', 'slide', 'text'].includes(kindOf(m.media.name).id)], rest: ['그 밖', m => !groups.photo[1](m) && !groups.paper[1](m)] };

/** 이 방에서 대화와 파일 가운데 무엇을 볼지. */
function fileSide(on, opening) {
  if (filing !== on) [fileKind, fileWords] = ['', ''];
  filing = on;
  $('room-files').hidden = !on;
  $('see-talk').ariaPressed = !on;
  $('see-files').ariaPressed = on;
  if (on) safely(loadRoomFiles)();
  else if (!opening) markRead(); // 방을 여는 중이면 안 읽은 첫 글에 선 다음에
}
async function loadRoomFiles() {
  const id = room, list = await api('GET', `/api/rooms/${id}/media`);
  if (id !== room || !filing) return;
  roomShelf = list;
  drawRoomFiles();
}
let roomFileTimer;
/** 보고 있는 방에 파일이 오거나 지워졌을 때. */
const roomFilesChanged = m => { if (filing && m.room === room && (m.media || m.deleted)) { clearTimeout(roomFileTimer); roomFileTimer = setTimeout(() => loadRoomFiles().catch(() => { }), 150); } };

/** 같은 이름으로 다시 보낸 것은 새것만 보이고 앞의 것은 그 안에 둠. */
function newest(list) {
  const all = new Map();
  for (const m of list) all.set(m.media.name, [...all.get(m.media.name) ?? [], m]);
  return [...all.values()];
}
function drawRoomFiles() {
  const words = fileWords.toLowerCase(), all = newest(roomShelf), has = Object.entries(groups).filter(([id, [, fits]]) => !id || all.some(([m]) => fits(m)));
  const seen = all.filter(([m]) => groups[fileKind][1](m) && (!words || `${m.media.name} ${m.text} ${m.name}`.toLowerCase().includes(words)));
  const line = seen.map(([m]) => m);
  $('room-kinds').replaceChildren(...(all.length > 1 && has.length > 2 ? has.map(([id, [label]]) => el('button', { ariaPressed: fileKind === id, onclick: () => { fileKind = id; drawRoomFiles(); } }, label)) : []));
  $('find-room-file').parentElement.hidden = all.length < 2;
  if ($('find-room-file').value !== fileWords) $('find-room-file').value = fileWords;
  const out = [];
  let on;
  if (!here().members && !fileKind && !words) out.push(el('div', { className: 'entry' }, el('button', { className: 'sample', onclick: safely(async () => { show('files'); await go('home'); }), ariaLabel: '함께 쓰는 폴더 열기' }, sheetIcon('', true)), el('strong', {}, '함께 쓰는 폴더'), el('small', {}, '모두가 쓰는 파일')));
  for (const [m, ...older] of seen) {
    if (day(m.at) !== on) out.push(el('h3', {}, on = day(m.at)));
    const pic = picture(m.media.name) && m.media.size < 4e7;
    const open = () => lookMedia(m, line), more = at => { menu(at, [
      ['chat', '대화에서 보기', async () => { fileSide(false); await goTo(m.n); }], ['download', '받기', () => get(`/api/media/${m.n}`)], ['move', '함께 쓰는 파일에 넣기', () => keepFile(m)], ['send', '다른 대화로 보내기', () => forward(m)],
      older.length > 0 && ['clock', `앞의 것 ${older.length}개 보기`, () => lookMedia(older[0], older)], m.from === state.me.id && null, m.from === state.me.id && ['trash', '모두에게서 지우기', () => erase(m), true]].filter(item => item !== false)); };
    out.push(el('div', { className: 'entry', oncontextmenu: event => { event.preventDefault(); more(event); } },
      el('button', { className: 'sample', onclick: open, ariaLabel: `${m.media.name} 보기` }, pic ? el('img', { src: `/api/media/${m.n}?show=true`, alt: '', loading: 'lazy' }) : sheetIcon(m.media.name)),
      el('strong', { title: m.media.name }, m.media.name), el('small', {}, `${m.from === state.me.id ? '나' : m.name}, ${size(m.media.size)}${older.length ? `, 앞의 것 ${older.length}개` : ''}`),
      el('button', { className: 'icon', title: '더 보기', onclick: event => more(event.currentTarget) }, icon('more'))));
  }
  if (!seen.length) out.push(el('div', { className: 'nothing' }, icon('folder'), el('strong', {}, all.length ? '찾는 파일이 없습니다' : '이 방에는 아직 파일이 없습니다'),
    !all.length && el('p', {}, '여기에 끌어다 놓거나 추가하기를 누르세요. 대화에 보낸 파일도 모두 여기에 모입니다.')));
  $('room-shelf').replaceChildren(...out);
}
$('see-talk').onclick = () => fileSide(false);
$('see-files').onclick = () => fileSide(true);
$('room-add').onclick = () => $('attach').click();
$('find-room-file').addEventListener('input', () => { fileWords = $('find-room-file').value.trim(); drawRoomFiles(); });
/** 파일 화면 왼쪽에 방마다 하나씩. 누르면 그 방의 파일이 열림. */
const roomPlaces = () => [el('h3', {}, '대화방의 파일'), ...[...state.rooms].filter(r => !r.direct || other(r)).sort((a, b) => (b.last?.n ?? 0) - (a.last?.n ?? 0)).slice(0, 8).map(r =>
  el('button', { onclick: safely(async () => { show('chat'); await openRoom(r.id); fileSide(true); }) }, roomFace(r, 'small'), el('span', {}, roomName(r))))];
