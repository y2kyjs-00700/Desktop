'use strict';
// 대화
let room, opening, coming = [], unsent = [], landed = true, items = [], oldest = false, near = true, answering, editing, readLine = 0, looking = '';
const drafts = {}, typing = {}, flow = keeper(), rows = keeper();
const muted = new Set(JSON.parse(localStorage.muted ?? '[]'));
const here = () => state.rooms.find(r => r.id === room);

const other = r => r.direct ? person(r.members.find(id => id !== state.me.id)) : null;
const roomName = r => r.direct ? other(r)?.name ?? '나간 사람' : r.name;
const roomFace = (r, extra) => r.direct ? face(other(r), extra) : el('span', { className: `face group ${extra ?? ''}`, ariaHidden: 'true', vars: { '--dye': r.members ? dye(r.id) : '#12304f' } }, el('s'), el('s'), el('s'));
const members = r => r.members ? r.members.map(person).filter(Boolean) : state.people;
const typists = r => Object.entries(typing[r.id] ?? {}).filter(([, until]) => until > Date.now()).map(([id]) => person(id)?.name).filter(Boolean);
const seenBy = m => { const r = state.rooms.find(r => r.id === m.room); return Object.entries(r.reads).filter(([id, n]) => id !== m.from && n >= m.n).map(([id]) => person(id)).filter(Boolean); };
const others = r => members(r).filter(p => p.id !== state.me.id).length;
const seenAll = m => { const count = others(state.rooms.find(r => r.id === m.room)); return count > 0 && seenBy(m).length >= count; };
const ticks = m => m.pending ? icon('clock') : el('span', { className: seenAll(m) ? 'tick all' : 'tick', role: 'img', ariaLabel: seenAll(m) ? '모두 읽음' : '보냄' }, icon(seenAll(m) ? 'checks' : 'check'));
const mediaWord = media => voiceLength(media.name) ? `음성 ${talkClock(voiceLength(media.name))}` : ({ image: '사진', video: '영상', audio: '소리' })[kindOf(media.name).id] ?? media.name;
const gist = m => m.deleted ? '지운 메시지' : m.media ? [icon(voiceLength(m.media.name) ? 'mic' : kindOf(m.media.name).id === 'image' ? 'image' : 'folder'), m.text || mediaWord(m.media)] : m.text;

// ── 대화 목록 ──
function drawRooms() {
  const total = state.rooms.reduce((sum, r) => sum + (muted.has(r.id) ? 0 : r.unread), 0);
  badge(total);
  document.title = total ? `(${total}) 모아` : '모아';
  $('rail-unread').hidden = !total;
  $('rail-unread').textContent = total > 99 ? '99+' : total;
  if (looking) return;
  const sorted = [...state.rooms].sort((a, b) => (b.last?.n ?? 0) - (a.last?.n ?? 0));
  sync($('rooms'), sorted.map(r => rows.keep(r.id, JSON.stringify([roomName(r), r.last, r.unread, typists(r), r.id === room, document.body.classList.contains('listing'), drafts[r.id],
    muted.has(r.id), other(r)?.online, r.last?.from === state.me.id && seenAll(r.last), r.last && brief(r.last.at), !!state.talks[r.id]]), () => roomRow(r))));
}
function roomRow(r) {
  const who = typists(r), m = r.last;
  const said = who.length ? el('span', { className: 'typing' }, r.direct ? '입력 중' : `${who[0]} 님이 입력 중`)
    : r.id !== room && drafts[r.id] ? [el('span', { className: 'draft' }, '쓰던 글'), drafts[r.id]]
      : !m ? '아직 메시지가 없습니다'
        : m.note ? callWord(m) || `${m.name} 님이 ${m.text}`
          : [m.from === state.me.id ? ticks(m) : !r.direct && `${m.name}: `, gist(m)];
  return el('button', { className: 'room', ariaCurrent: r.id === room && !document.body.classList.contains('listing') ? 'true' : null, onclick: safely(() => openRoom(r.id)), oncontextmenu: event => { event.preventDefault(); roomMenu(r, event); } },
    roomFace(r), el('span', { className: 'about' },
      el('span', { className: 'line' }, el('strong', {}, roomName(r)), state.talks[r.id] && el('span', { className: 'talks', role: 'img', ariaLabel: '말하는 중' }, icon('waves')), muted.has(r.id) && icon('mute'), m && el('time', { className: r.unread ? 'new' : '' }, brief(m.at))),
      el('span', { className: 'line' }, el('span', { className: 'said' }, said), r.unread > 0 && el('b', { className: muted.has(r.id) ? 'quiet' : '', ariaLabel: `안 읽은 메시지 ${r.unread}개` }, r.unread > 99 ? '99+' : r.unread))));
}
function roomMenu(r, at) {
  menu(at, [
    ['mute', muted.has(r.id) ? '알림 켜기' : '알림 끄기', () => { muted.has(r.id) ? muted.delete(r.id) : muted.add(r.id); localStorage.muted = JSON.stringify([...muted]); drawRooms(); quietChanged(); }],
    !r.direct && (r.members || state.me.owner) && ['edit', '이름 바꾸기', () => renameRoom(r)],
    r.members && !r.direct && ['invite', '사람 더하기', () => addPeople(r)],
    r.members && !r.direct && null,
    r.members && !r.direct && ['leave', '대화방에서 나가기', () => leaveRoom(r), true],
  ].filter(item => item !== false && item !== undefined));
}

let findTimer;
$('find-chat').addEventListener('input', () => {
  looking = $('find-chat').value.trim();
  clearTimeout(findTimer);
  if (!looking) return drawRooms();
  findTimer = setTimeout(safely(async () => {
    const words = looking, found = await api('GET', `/api/messages?q=${q(words)}`);
    if (words !== looking) return;
    const rooms = state.rooms.filter(r => roomName(r).toLowerCase().includes(words.toLowerCase()));
    $('rooms').replaceChildren(
      ...(rooms.length ? [el('h3', {}, '대화'), ...rooms.map(roomRow)] : []),
      ...(found.length ? [el('h3', {}, '메시지'), ...found.map(m => foundRow(m, words))] : []),
      ...(!rooms.length && !found.length ? [el('p', { className: 'none' }, `찾는 말이 들어간 대화가 없습니다: ${words}`)] : []));
  }), 180);
});
$('find-chat').addEventListener('keydown', event => { if (event.key === 'Escape') { $('find-chat').value = ''; looking = ''; drawRooms(); } });
function foundRow(m, words) {
  const r = state.rooms.find(r => r.id === m.room), text = m.text || m.media?.name || '', at = text.toLowerCase().indexOf(words.toLowerCase());
  const from = Math.max(0, at - 18);
  return el('button', { className: 'room', onclick: safely(async () => { if (room !== m.room) await openRoom(m.room); document.body.classList.remove('listing'); await goTo(m.n); }) }, roomFace(r),
    el('span', { className: 'about' }, el('span', { className: 'line' }, el('strong', {}, roomName(r)), el('time', {}, brief(m.at))),
      el('span', { className: 'line' }, el('span', { className: 'said' }, `${m.name}: `, from ? '…' : '', text.slice(from, at), at >= 0 && el('mark', {}, text.slice(at, at + words.length)), text.slice(Math.max(at + words.length, from))))));
}

// ── 대화 열기 ──
/** limit: 묻는 것마다 언제 그만둘지 정해 주는 것 */
async function openRoom(id, stay, limit) {
  const want = opening = state.rooms.find(r => r.id === id)?.id ?? state.rooms[0].id;
  coming = []; // 받는 동안 온 글과 바뀐 글. 끝에 끼워 넣음
  let page = await api('GET', `/api/rooms/${want}/messages`, undefined, limit?.());
  if (opening !== want) return; // 그사이 다른 방을 눌렀음
  const r = state.rooms.find(r => r.id === want);
  if ((r?.last?.n ?? 0) > (page.at(-1)?.n ?? 0)) page = await api('GET', `/api/rooms/${want}/messages`, undefined, limit?.()); // 받는 사이에 새 글이 왔음
  let start = page.length < 50;
  // 안 읽은 첫 글이 보이도록 거기까지 거슬러 받음. 아주 많으면 500개에서 멈춤.
  while (r?.unread && !start && page[0].n > r.read + 1 && page.length < 500) {
    const older = await api('GET', `/api/rooms/${want}/messages?before=${page[0].n}`, undefined, limit?.());
    start = older.length < 50;
    page = [...older, ...page];
  }
  if (opening !== want || !r) return;
  opening = undefined;
  if (room && room !== want) { if ($('text').value.trim() && !editing) drafts[room] = $('text').value; else delete drafts[room]; }
  const moved = room !== r.id;
  localStorage.room = room = r.id;
  readLine = r.unread ? r.read : 0;
  const late = new Map(coming.map(m => [m.n, m])), last = page.at(-1)?.n ?? 0;
  items = [...page.map(m => late.get(m.n) ?? m), ...[...late.values()].filter(m => m.n > last), ...unsent.filter(m => m.room === want)];
  oldest = start;
  flow.had.clear();
  if (!stay) document.body.classList.remove('listing');
  if (moved) {
    fileSide(false, true);
    answer(null);
    $('text').value = drafts[room] ?? '';
    delete drafts[room];
    grow();
    $('flow').replaceChildren();
  }
  drawTop();
  drawTalk();
  if (!$('info').hidden) drawInfo();
  land();
  drawRooms();
  markRead();
  if (moved && matchMedia('(hover: hover)').matches && tab === 'chat') $('text').focus();
}
/** 안 읽은 곳이 있으면 거기, 없으면 맨 아래를 보여 줌. 화면이 가려져 있으면 보일 때 함. */
function land() {
  const box = $('messages'), line = $('flow').querySelector('.unread-line');
  landed = box.clientHeight > 0;
  if (!line || !landed || box.scrollHeight <= box.clientHeight) return bottom();
  line.scrollIntoView({ block: 'center' });
  near = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  $('to-bottom').hidden = near;
}
/** 다시 이어졌을 때. 그사이 온 글을 끼워 넣고, 못 보낸 글과 보던 자리는 그대로 둠. */
async function catchUp(within) {
  const id = room, page = id ? await api('GET', `/api/rooms/${id}/messages`, undefined, within && AbortSignal.timeout(within)) : [];
  if (!id || id !== room) return;
  // 받는 동안 온 글은 받은 것보다 새것이므로 뒤에 둠.
  const had = items.filter(m => m.n), first = page[0]?.n ?? 0, last = page.at(-1)?.n ?? 0, old = had.filter(m => m.n < first);
  const gap = page.length === 50 && old.length && !had.some(m => m.n >= first && m.n <= last);
  items = [...(gap ? [] : old), ...page, ...had.filter(m => m.n > last), ...unsent.filter(m => m.room === id)];
  if (gap) oldest = false;
  drawTop();
  drawTalk();
  if (near) bottom();
  markRead();
}
function drawTop() {
  const r = here();
  if (!r) return;
  const who = typists(r), one = other(r);
  const under = who.length ? el('small', { className: 'typing' }, r.direct ? '입력 중' : `${who.join(', ')} 님이 입력 중`)
    : el('small', {}, r.direct ? !one ? '모아에서 나간 사람입니다' : one.online ? '지금 들어와 있음' : one.seen ? `마지막으로 본 때 ${when(one.seen)}` : '아직 들어오지 않음'
      : members(r).length > 6 ? `${members(r).length}명, 지금 ${members(r).filter(p => p.online).length}명 들어와 있음` : members(r).map(p => p.id === state.me.id ? '나' : p.name).join(', '));
  $('talk-who').replaceChildren(roomFace(r), el('span', {}, el('strong', {}, roomName(r)), under));
  $('text').disabled = $('attach').disabled = r.direct && !one;
  drawVoice();
}

/** 같은 사람이 5분 안에 이어 쓴 것은 한 덩어리로. */
function drawTalk() {
  const out = [], r = here();
  if (!r) return;
  const keep = (key, mark, make) => out.push(flow.keep(key, mark, make));
  if (!items.length) keep('empty', '', () => el('div', { className: 'hello' }, roomFace(r, 'big'), el('strong', {}, roomName(r)), el('p', {}, '첫 메시지를 보내 보세요. 파일은 이 화면에 끌어다 놓아도 됩니다.')));
  let before, lined = false;
  items.forEach((m, i) => {
    const fresh = !before || daysAgo(before.at) !== daysAgo(m.at);
    if (fresh) keep(`day ${m.key ?? m.n}`, day(m.at), () => el('div', { className: 'day' }, el('span', {}, day(m.at))));
    if (readLine && !lined && m.n > readLine && m.from !== state.me.id) { lined = true; keep('unread', '', () => el('div', { className: 'unread-line' }, el('span', {}, '여기부터 안 읽음'))); }
    const after = items[i + 1];
    const near5 = (a, b) => a && b && !a.note && !b.note && a.from === b.from && Math.abs(new Date(b.at) - new Date(a.at)) < 3e5 && daysAgo(a.at) === daysAgo(b.at);
    const first = fresh || !near5(before, m), end = !near5(m, after);
    const mine = m.from === state.me.id;
    keep(m.key ?? m.n, JSON.stringify([m, first, end, mine && seenAll(m), dye(m.from)]), () => m.note ? el('div', { className: 'day note' }, el('span', {}, callWord(m) ? [icon('call'), `${callWord(m)}, ${time(m.at)}`] : `${m.name} 님이 ${m.text}`)) : bubble(m, first, end));
    before = m;
  });
  sync($('flow'), out);
}

const faces = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
function bubble(m, first, end) {
  const mine = m.from === state.me.id, r = here(), kind = m.media && kindOf(m.media.name).id, url = m.blob ?? `/api/media/${m.n}?x=1`;
  const alone = !m.media && !m.reply && /^(\p{Extended_Pictographic}|\p{Emoji_Component}|\s){1,8}$/u.test(m.text) && !/^[\d\s#*]+$/.test(m.text);
  const visual = m.media && !m.pending && shows(m.media.name) && ['image', 'video'].includes(kind) || m.blob;
  const body = el('div', { className: `bubble${alone && !m.deleted ? ' alone' : ''}${visual && !m.deleted ? ' visual' : ''}` },
    first && !mine && !r.direct && el('div', { className: 'who', vars: { '--dye': dye(m.from) } }, m.name),
    m.reply && !m.deleted && el('button', { className: 'quote', vars: { '--dye': dye(m.reply.from) }, onclick: safely(() => goTo(m.reply.n)) }, el('strong', {}, m.reply.from === state.me.id ? '나' : m.reply.name), el('span', {}, gist(m.reply))),
    m.media && attachment(m, kind, visual, url),
    m.deleted ? el('span', { className: 'gone' }, icon('trash'), '지운 메시지입니다') : m.text && el('span', { className: 'words' }, linked(m.text)),
    el('span', { className: 'meta' }, m.edited && !m.deleted && el('span', {}, '고침'), el('time', {}, time(m.at)), mine && !m.deleted && ticks(m)),
    m.failed && el('div', { className: 'failed' }, m.failed, el('button', { onclick: () => { drop(m); m.again(); } }, '다시 보내기'), el('button', { onclick: () => drop(m) }, '지우기')));
  const counts = {};
  for (const face of Object.values(m.reactions ?? {})) counts[face] = (counts[face] ?? 0) + 1;
  return el('div', { className: `message${mine ? ' mine' : ''}${first ? ' first' : ''}${end ? ' end' : ''}`, dataset: { n: m.n ?? '' }, oncontextmenu: event => { if (!m.n || event.target.closest('a') || getSelection().toString()) return; event.preventDefault(); messageMenu(m, event); } },
    !mine && !r.direct && (end ? face({ id: m.from, name: m.name }, 'small') : el('span', { className: 'gap' })),
    el('div', { className: 'stack' }, body,
      Object.keys(counts).length > 0 && el('button', { className: 'reactions', title: Object.entries(m.reactions).map(([id, f]) => `${id === state.me.id ? '나' : person(id)?.name ?? '나간 사람'} ${f}`).join('\n'), onclick: event => react(m, event.currentTarget) },
        Object.entries(counts).map(([f, n]) => el('span', { className: m.reactions[state.me.id] === f ? 'my' : '' }, f, n > 1 && ` ${n}`)))),
    m.n && !m.deleted && el('div', { className: 'tools' },
      el('button', { className: 'icon', title: '공감', onclick: event => react(m, event.currentTarget) }, icon('smile')),
      el('button', { className: 'icon', title: '답장', onclick: () => answer(m) }, icon('reply')),
      el('button', { className: 'icon', title: '더 보기', onclick: event => messageMenu(m, event.currentTarget) }, icon('more'))));
}
function attachment(m, kind, visual, url) {
  const name = m.media.name;
  const load = m.pending && el('div', { className: 'load' }, el('progress', { max: 1, value: m.sent ?? 0 }), el('button', { type: 'button', className: 'icon', title: '그만 올리기', onclick: () => m.stop?.() }, icon('close')));
  if (voiceLength(name)) return voiceNote(m, load);
  if (visual) return el('div', { className: 'shot' },
    kind === 'video' ? el('video', { src: `${url}&show=true`, controls: true, preload: 'metadata' })
      : el('button', { onclick: () => m.n && lookMedia(m), ariaLabel: `${name} 크게 보기` }, el('img', { src: m.blob ?? `${url}&show=true`, alt: name, loading: 'lazy' })), load);
  return el('div', { className: 'file' }, sheetIcon(name),
    el('button', { className: 'open', disabled: !m.n, onclick: () => lookMedia(m) }, el('strong', {}, name), el('small', {}, `${kindOf(name).label}, ${size(m.media.size)}`)),
    kind === 'audio' && m.n && el('audio', { src: `${url}&show=true`, controls: true, preload: 'none' }),
    load || m.n && el('button', { className: 'icon', title: '받기', onclick: () => get(`/api/media/${m.n}`) }, icon('download')));
}
function lookMedia(m, from) {
  const list = (from ?? items).filter(x => x.media && x.n && (from || !x.deleted));
  look(list.map(x => ({
    name: x.media.name, url: `/api/media/${x.n}?x=1`, note: `${x.from === state.me.id ? '나' : x.name}, ${when(x.at)}`,
    actions: [['move', '파일에 넣기', () => keepFile(x)], ['download', '받기', () => get(`/api/media/${x.n}`)]],
  })), list.findIndex(x => x.n === m.n));
}
const keepFile = async m => { const { path } = await api('POST', `/api/media/${m.n}/save`, { folder: '' }); notice(`파일에 넣었습니다: ${last(path)}`, '보기', () => showFile(path)); };

function react(m, at) {
  menu(at, [], el('div', { className: 'faces' }, faces.map(f => el('button', { className: m.reactions?.[state.me.id] === f ? 'my' : '', ariaLabel: `${f} 공감`, onclick: safely(async () => { closeMenu(); changed(await api('PUT', `/api/messages/${m.n}/reaction`, { face: f })); }) }, f))));
}
function messageMenu(m, at) {
  const mine = m.from === state.me.id;
  if (m.deleted) return;
  menu(at, [
    ['reply', '답장', () => answer(m)],
    m.text && ['copy', '복사', async () => { await navigator.clipboard.writeText(m.text); notice('복사했습니다.'); }],
    m.media && ['download', '받기', () => get(`/api/media/${m.n}`)],
    m.media && ['move', '파일에 넣기', () => keepFile(m)],
    ['send', '다른 대화로 보내기', () => forward(m)],
    mine && !m.media && ['edit', '고치기', () => edit(m)],
    mine && ['checks', '읽은 사람', () => readers(m)],
    mine && null,
    mine && ['trash', '모두에게서 지우기', () => erase(m), true],
  ].filter(item => item !== false && item !== '' && item !== undefined), el('div', { className: 'faces' }, faces.map(f => el('button', { className: m.reactions?.[state.me.id] === f ? 'my' : '', ariaLabel: `${f} 공감`, onclick: safely(async () => { closeMenu(); changed(await api('PUT', `/api/messages/${m.n}/reaction`, { face: f })); }) }, f))));
}
const readers = m => sheet({ title: '읽은 사람', body: el('ul', { className: 'rows' }, seenBy(m).length ? seenBy(m).map(p => el('li', {}, face(p), p.name)) : el('li', { className: 'none' }, '아직 읽은 사람이 없습니다.')) });
const erase = m => sheet({ title: '이 메시지를 지울까요?', body: el('p', {}, '모두의 화면에서 사라지고 되돌릴 수 없습니다.'), ok: '지우기', danger: true, work: async () => changed(await api('DELETE', `/api/messages/${m.n}`)) });
/** 어느 대화로 보낼지 고르는 창. work는 고른 방 번호들을 받음. */
function pickRooms(work) {
  const to = new Set();
  return sheet({
    title: '어디로 보낼까요?', ok: '보내기', body: el('ul', { className: 'rows pick' }, state.rooms.filter(r => !r.direct || other(r)).map(r => el('li', {}, el('label', {}, el('input', { type: 'checkbox', onchange: event => event.target.checked ? to.add(r.id) : to.delete(r.id) }), roomFace(r), roomName(r))))),
    work: () => { if (!to.size) throw new Error('보낼 대화를 골라 주세요.'); return work([...to]); },
  });
}
const forward = m => pickRooms(async to => {
  for (const id of to) await api('POST', `/api/rooms/${id}/messages`, { text: m.text, media: m.media ? m.n : 0 });
  notice(`${to.length}곳에 보냈습니다.`);
});

/** 그 메시지로 감. 아직 안 불러온 것이면 앞의 것을 불러오며 찾음. */
async function goTo(n) {
  while (!oldest && items.length && items[0].n > n) await more();
  const node = $('flow').querySelector(`[data-n="${n}"]`);
  if (!node) return notice('지금은 볼 수 없는 메시지입니다.');
  node.scrollIntoView({ block: 'center' });
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
}
let loading;
function more() {
  return loading ??= (async () => {
    try {
      const from = room, page = await api('GET', `/api/rooms/${room}/messages?before=${items[0].n}`);
      if (from !== room) return;
      const box = $('messages'), height = box.scrollHeight - box.scrollTop;
      items = [...page, ...items];
      oldest = page.length < 50;
      drawTalk();
      box.scrollTop = box.scrollHeight - height;
    } finally { loading = undefined; }
  })();
}
let wasAt = 0;
$('messages').addEventListener('scroll', () => {
  const box = $('messages');
  // 사진이 뒤늦게 자리를 차지해 밀린 것은 사람이 올려 본 것으로 치지 않음.
  near = box.scrollHeight - box.scrollTop - box.clientHeight < 60 || near && box.scrollTop >= wasAt - 1;
  wasAt = box.scrollTop;
  $('to-bottom').hidden = near;
  if (near) markRead();
  if (box.scrollTop < 300 && !oldest && items.length) safely(more)();
});
new ResizeObserver(() => { if (near) bottom(); }).observe($('flow'));
new ResizeObserver(() => { if (near) bottom(); }).observe($('messages'));
function bottom() {
  near = true;
  $('to-bottom').hidden = true;
  $('messages').scrollTop = $('messages').scrollHeight;
}
$('to-bottom').onclick = () => { bottom(); markRead(); };

// ── 새로 온 것 ──
async function arrived(m) {
  const r = state.rooms.find(r => r.id === m.room);
  if (!r) return refresh();
  if (opening === m.room) coming.push(m);
  const fresh = m.n > (r.last?.n ?? 0); // 상태를 새로 받을 때 이미 센 것은 또 세지 않음
  if (fresh) r.last = m;
  if (typing[r.id]) delete typing[r.id][m.from];
  if (m.from === state.me.id) r.reads[state.me.id] = m.n;
  else if (!m.note && fresh) {
    r.unread++;
    if (!muted.has(r.id) && (document.hidden || !document.hasFocus())) native('notify', { title: r.direct ? m.name : `${m.name} (${roomName(r)})`, body: m.media ? m.text || mediaWord(m.media) : m.text, room: r.id });
  }
  if (m.room === room) {
    add(m);
    drawTop();
    if (near || m.from === state.me.id) bottom();
    else { const count = $('to-bottom').querySelector('b'); count.hidden = false; count.textContent = r.unread; }
  }
  drawRooms();
  markRead();
  roomFilesChanged(m);
}
function add(m, instead) {
  const i = items.indexOf(instead), had = items.findIndex(x => x.n === m.n && m.n);
  if (had >= 0) { items[had] = m; if (i >= 0) items.splice(i, 1); }
  else if (i >= 0) items[i] = m;
  else items.push(m);
  items.sort((a, b) => (a.n ?? Infinity) - (b.n ?? Infinity));
  drawTalk();
}
const drop = m => { items = items.filter(x => x !== m); unsent = unsent.filter(x => x !== m); if (m.blob) URL.revokeObjectURL(m.blob); drawTalk(); };
function changed(m) {
  const r = state.rooms.find(r => r.id === m.room);
  if (r?.last?.n === m.n) r.last = m;
  if (opening === m.room) coming.push(m);
  if (m.room === room) {
    const i = items.findIndex(x => x.n === m.n);
    if (i >= 0) items[i] = m;
    for (const x of items) if (x.reply?.n === m.n) x.reply = { ...x.reply, text: m.text, media: m.media, deleted: m.deleted };
    drawTalk();
  }
  drawRooms();
  roomFilesChanged(m);
}
function heard({ room: id, member }) {
  (typing[id] ??= {})[member] = Date.now() + 4000;
  const draw = () => { drawRooms(); if (id === room) drawTop(); };
  draw();
  setTimeout(draw, 4100);
}
function wasRead({ room: id, member, n }) {
  const r = state.rooms.find(r => r.id === id);
  if (!r) return;
  r.reads[member] = n;
  if (member === state.me.id) { r.read = n; if (n >= (r.last?.n ?? 0)) r.unread = 0; }
  if (id === room) drawTalk();
  drawRooms();
}
// 화면에 실제로 보일 때만 읽은 것으로 침.
async function markRead() {
  const r = state && here();
  if (!r?.unread || tab !== 'chat' || filing || document.hidden || !near || document.body.classList.contains('listing') && innerWidth < 761) return;
  const n = items.findLast(m => m.n)?.n;
  if (!n) return;
  r.unread = 0;
  r.read = n;
  $('to-bottom').querySelector('b').hidden = true;
  drawRooms();
  await api('POST', `/api/rooms/${r.id}/read`, { n }).catch(() => { });
}
document.addEventListener('visibilitychange', markRead);
addEventListener('focus', markRead);

// ── 보내기 ──
let counter = 0;
function draft(r, text, media, reply) {
  return { key: `new ${++counter}`, room: r, from: state.me.id, name: state.me.name, at: new Date().toISOString(), text, media, reply, pending: true };
}
async function post(to, m, work) {
  unsent.push(m); // 방을 옮겼다 와도 못 보낸 글이 남아 있게
  if (to === room) { readLine = 0; add(m); bottom(); }
  try {
    const real = await work(m);
    unsent = unsent.filter(x => x !== m);
    if (m.blob) setTimeout(() => URL.revokeObjectURL(m.blob), 5000);
    if (to === room) add(real, m);
    const r = state.rooms.find(r => r.id === to);
    if (r && !(r.last?.n > real.n)) { r.last = real; drawRooms(); }
  } catch (error) {
    if (error.stopped) return drop(m);
    m.pending = false;
    m.failed = error.message;
    if (to === room) drawTalk(); else notice(error.message);
  }
}
function say(to, text, reply) {
  const m = draft(to, text, null, reply);
  m.again = () => say(to, text, reply);
  return post(to, m, () => api('POST', `/api/rooms/${to}/messages`, { text, reply: reply?.n }));
}
function hand(to, file, text, reply) {
  const m = draft(to, text, { name: file.name, size: file.size }, reply);
  if (picture(file.name) && file.size < 5e7) m.blob = URL.createObjectURL(file);
  m.again = () => hand(to, file, text, reply);
  return post(to, m, () => {
    const { done, stop } = put(`/api/rooms/${to}/media?name=${q(file.name)}&text=${q(text)}&reply=${reply?.n ?? 0}`, file, part => {
      m.sent = part;
      const bar = flow.had.get(m.key)?.node.querySelector('progress');
      if (bar) bar.value = part;
    });
    m.stop = stop;
    return done;
  });
}
$('composer').addEventListener('submit', event => {
  event.preventDefault();
  const text = $('text').value.trim();
  if (!text) return event.submitter && !editing ? safely(takeVoice)() : undefined; // 빈칸에서 단추를 누르면 음성 메시지
  if (text.length > 5000) return notice(`한 번에 5,000자까지 보낼 수 있습니다. 지금은 ${text.length.toLocaleString()}자입니다.`, null, null, true);
  $('text').value = '';
  told = 0;
  grow();
  if (editing) {
    const m = editing;
    answer(null);
    if (text !== m.text) safely(async () => changed(await api('PATCH', `/api/messages/${m.n}`, { text })))();
    return;
  }
  const reply = answering;
  answer(null);
  say(room, text, reply);
});
function grow() {
  $('text').style.height = 'auto';
  $('text').style.height = `${Math.min($('text').scrollHeight, 168)}px`;
  drawSend();
}
let told = 0;
$('text').addEventListener('input', () => {
  grow();
  if (!$('text').value || editing || Date.now() - told < 2500) return;
  told = Date.now();
  if (socket?.readyState === 1) socket.send(JSON.stringify({ typing: room }));
});
$('text').addEventListener('keydown', event => {
  // 한글 조합 중의 Enter는 글자를 끝내는 것이라 보내지 않음.
  const composing = event.isComposing || event.keyCode === 229;
  if (event.key === 'Enter' && !event.shiftKey && !composing) { event.preventDefault(); $('composer').requestSubmit(); }
  if (event.key === 'Escape' && !composing && (answering || editing)) { if (editing) $('text').value = ''; answer(null); grow(); }
  if (event.key === 'ArrowUp' && !$('text').value) { const mine = items.findLast(m => m.n && m.from === state.me.id && !m.deleted && !m.media && !m.note); if (mine) { event.preventDefault(); edit(mine); } }
});
function answer(m) {
  answering = m && { n: m.n, from: m.from, name: m.name, text: m.text, media: m.media, deleted: false };
  editing = undefined;
  $('replying').hidden = !m;
  if (!m) return;
  $('replying').replaceChildren(icon('reply'), el('span', { vars: { '--dye': dye(m.from) } }, el('strong', {}, `${m.from === state.me.id ? '나' : m.name}에게 답장`), el('small', {}, gist(m))), el('button', { type: 'button', className: 'icon', title: '답장 안 하기', onclick: () => answer(null) }, icon('close')));
  $('text').focus();
}
function edit(m) {
  answer(null);
  editing = m;
  $('replying').hidden = false;
  $('replying').replaceChildren(icon('edit'), el('span', {}, el('strong', {}, '메시지 고치기'), el('small', {}, m.text)), el('button', { type: 'button', className: 'icon', title: '고치지 않기', onclick: () => { $('text').value = ''; grow(); answer(null); } }, icon('close')));
  $('text').value = m.text;
  grow();
  $('text').focus();
}
const smiles = '😀 😄 😂 🥹 😊 😍 😘 😎 🤔 😅 😭 😡 😱 🥳 😴 🤗 👍 👎 👏 🙏 💪 👌 🤝 👋 ❤️ 💛 💙 💔 🔥 ✨ 🎉 🎂 ☕️ 🍚 🍺 🍜 🏠 🚗 ✈️ ⏰ 📌 📎 ✅ ❌ ❓ ❗️ 💯 🌧️'.split(' ');
$('faces').onclick = () => menu($('faces'), [], el('div', { className: 'faces many' }, smiles.map(f => el('button', { onclick: () => { closeMenu(); $('text').setRangeText(f, $('text').selectionStart, $('text').selectionEnd, 'end'); $('text').focus(); grow(); } }, f))));

// 파일은 보내기 전에 한 번 보여 주고 말을 덧붙일 수 있게 함.
function sendFiles(files) {
  if (!files.length) return;
  const to = room, reply = answering, note = el('input', { placeholder: '덧붙일 말', maxLength: 1000, ariaLabel: '덧붙일 말', autocomplete: 'off' }), blobs = [];
  return sheet({
    title: files.length === 1 ? '이 파일을 보낼까요?' : `파일 ${files.length}개를 보낼까요?`, ok: '보내기', wide: true,
    body: [el('ul', { className: 'rows' }, files.slice(0, 30).map(file => {
      const pic = picture(file.name) && file.size < 5e7 && (blobs.push(URL.createObjectURL(file)), blobs.at(-1));
      return el('li', { className: pic && files.length === 1 ? 'large' : '' }, pic ? el('img', { src: pic, alt: '' }) : sheetIcon(file.name), el('span', { className: 'grow' }, el('strong', {}, file.name), el('small', {}, size(file.size))));
    })), files.length > 30 && el('p', {}, `그 밖에 ${files.length - 30}개`), note],
    work: () => { answer(null); files.forEach((file, i) => hand(to, file, i === files.length - 1 ? note.value.trim() : '', i ? null : reply)); },
  }).finally(() => blobs.forEach(URL.revokeObjectURL));
}
$('attach').onclick = () => $('attach-input').click();
$('attach-input').onchange = () => { const files = [...$('attach-input').files]; $('attach-input').value = ''; sendFiles(files); };
$('text').addEventListener('paste', event => {
  const files = [...event.clipboardData.files];
  if (!files.length) return;
  event.preventDefault();
  const stamp = new Date().toLocaleString('sv').replace(/[: ]/g, '-');
  sendFiles(files.map((file, i) => /^image\.\w+$/.test(file.name) ? new File([file], `붙인 사진 ${stamp}${i ? ` ${i + 1}` : ''}.${tail(file.name)}`, { type: file.type }) : file));
});
droppable($('talk'), found => sendFiles(found.map(f => f.file)));

// ── 방 만들기와 정보 ──
const pickPeople = (people, chosen, changed) => el('ul', { className: 'rows pick' }, people.length ? people.map(p => el('li', {}, el('label', {}, el('input', { type: 'checkbox', onchange: event => { event.target.checked ? chosen.add(p.id) : chosen.delete(p.id); changed?.(); } }), face(p), p.name))) : el('li', { className: 'none' }, '더할 사람이 없습니다. 사람 화면에서 먼저 초대해 주세요.'));
$('new-chat').onclick = () => {
  const chosen = new Set(), name = el('input', { maxLength: 40, placeholder: '여행 준비', autocomplete: 'off' });
  const field = el('label', { className: 'field', hidden: true }, '대화방 이름', name);
  const people = state.people.filter(p => p.id !== state.me.id);
  sheet({
    title: '새 대화', ok: people.length ? '시작하기' : undefined, body: [people.length > 0 && el('p', {}, '한 명을 고르면 둘만의 대화, 여러 명을 고르면 단체 대화가 됩니다.'), pickPeople(people, chosen, () => { field.hidden = chosen.size < 2; }), field],
    work: async () => {
      if (!chosen.size) throw new Error('대화할 사람을 골라 주세요.');
      if (chosen.size > 1 && !name.value.trim()) { name.focus(); throw new Error('대화방 이름을 적어 주세요.'); }
      await start([...chosen], name.value.trim());
    },
  });
};
async function start(ids, name) {
  const made = await api('POST', '/api/rooms', { members: ids, name, direct: ids.length === 1 && !name });
  await refresh();
  show('chat');
  await openRoom(made.id);
}
const renameRoom = r => ask('대화방 이름 바꾸기', '이름', r.name, '바꾸기', async name => { await api('PATCH', `/api/rooms/${r.id}`, { name }); await refresh(); });
const addPeople = r => { const chosen = new Set(); return sheet({ title: '사람 더하기', ok: '더하기', body: pickPeople(state.people.filter(p => !r.members.includes(p.id)), chosen), work: async () => { if (!chosen.size) throw new Error('더할 사람을 골라 주세요.'); await api('PATCH', `/api/rooms/${r.id}`, { add: [...chosen] }); await refresh(); } }); };
const leaveRoom = r => sheet({ title: `'${r.name}'에서 나갈까요?`, body: el('p', {}, '다시 들어오려면 남은 사람이 더해 주어야 합니다.'), ok: '나가기', danger: true, work: async () => { await api('POST', `/api/rooms/${r.id}/leave`); room = undefined; await refresh(); await openRoom(state.rooms[0].id); } });

async function drawInfo() {
  const r = here(), one = other(r), shared = await api('GET', `/api/rooms/${r.id}/media`);
  if (r.id !== room) return;
  const seen = shared.filter(m => picture(m.media.name)), rest = shared.filter(m => !picture(m.media.name));
  $('info').replaceChildren(
    el('header', { className: 'top' }, el('strong', {}, '대화 정보'), el('button', { className: 'icon', title: '닫기', onclick: () => { $('info').hidden = true; } }, icon('close'))),
    el('div', { className: 'scroll' },
      el('div', { className: 'card' }, roomFace(r, 'big'), el('h2', {}, roomName(r)), el('p', {}, r.direct ? one?.online ? '지금 들어와 있음' : one?.seen ? `마지막으로 본 때 ${when(one.seen)}` : '' : `${members(r).length}명`),
        el('div', { className: 'acts' }, el('button', { onclick: () => $('talk-find').click() }, icon('search'), '찾기'),
          !r.direct && (r.members || state.me.owner) && el('button', { onclick: () => renameRoom(r) }, icon('edit'), '이름'),
          r.members && !r.direct && el('button', { onclick: () => addPeople(r) }, icon('invite'), '더하기'))),
      seen.length > 0 && [el('h3', {}, `사진 ${seen.length}`), el('div', { className: 'shots' }, seen.slice(0, 12).map(m => el('button', { onclick: () => lookMedia(m, seen), ariaLabel: m.media.name }, el('img', { src: `/api/media/${m.n}?show=true`, alt: '', loading: 'lazy' }))))],
      rest.length > 0 && [el('h3', {}, `파일 ${rest.length}`), el('ul', { className: 'rows' }, rest.slice(0, 12).map(m => el('li', {}, sheetIcon(m.media.name), el('button', { className: 'open grow', onclick: () => lookMedia(m, rest) }, el('strong', {}, m.media.name), el('small', {}, `${size(m.media.size)}, ${brief(m.at)}`)))))],
      !r.direct && [el('h3', {}, '함께 있는 사람'), el('ul', { className: 'rows' }, members(r).map(p => el('li', {}, face(p), el('span', { className: 'grow' }, p.id === state.me.id ? `${p.name} (나)` : p.name), p.id !== state.me.id && el('button', { className: 'icon', title: `${p.name} 님과 대화`, onclick: safely(() => start([p.id])) }, icon('chat')))))]));
}
$('talk-info').onclick = $('talk-who').onclick = () => { $('info').hidden = !$('info').hidden; if (!$('info').hidden) safely(drawInfo)(); };
$('talk-find').onclick = () => {
  const word = el('input', { type: 'search', placeholder: '찾을 말', ariaLabel: '찾을 말', autocomplete: 'off' }), found = el('div', { className: 'found' });
  let timer;
  word.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(safely(async () => {
    const words = word.value.trim(), list = words ? await api('GET', `/api/messages?room=${room}&q=${q(words)}`) : [];
    if (words !== word.value.trim()) return;
    found.replaceChildren(...list.map(m => { const row = foundRow(m, words); row.onclick = safely(async () => { row.closest('dialog').close(); await goTo(m.n); }); return row; }), ...(words && !list.length ? [el('p', { className: 'none' }, '찾은 메시지가 없습니다.')] : []));
  }), 150); });
  sheet({ title: `${roomName(here())}에서 찾기`, body: [word, found], wide: true });
};
$('back').onclick = () => { document.body.classList.add('listing'); drawRooms(); };
