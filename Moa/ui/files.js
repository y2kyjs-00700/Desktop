'use strict';
// 파일
let place = 'home', at = '', shelf = [], anchor, cursor, words = '';
const picks = new Set();
const order = JSON.parse(localStorage.order ?? '{"by":"name","down":false}');
const touch = matchMedia('(hover: none)');
const places = { home: ['folder', '모든 파일'], recent: ['clock', '최근 파일'], pictures: ['image', '사진'], trash: ['trash', '휴지통'] };
const url = (path, version) => `/api/download?path=${q(path)}${version ? `&version=${version}` : ''}`;
const idOf = e => e.id ?? e.path;
const chosen = () => shelf.filter(e => picks.has(idOf(e)));

// ── 불러오기 ──
let asked = 0;
async function loadFiles() {
  const mine = ++asked, from = { place, at, words };
  const [list, room] = await Promise.all([
    place === 'found' ? api('GET', `/api/search?q=${q(words)}`) : place === 'recent' ? api('GET', '/api/recent') : place === 'pictures' ? api('GET', '/api/recent?pictures=true')
      : place === 'trash' ? api('GET', '/api/trash').then(all => all.map(t => ({ ...t, name: last(t.path) })))
        : api('GET', `/api/files?path=${q(at)}`).catch(error => { if (error.status !== 404 || !at) throw error; return null; }),
    api('GET', '/api/space'),
  ]);
  if (mine !== asked) return;
  if (!list) return go('home', parent(from.at)); // 보고 있던 폴더가 없어졌음
  shelf = place === 'found' ? withInside(list) : list;
  for (const id of picks) if (!shelf.some(e => idOf(e) === id)) picks.delete(id);
  drawPlaces(room);
  drawShelf();
  if (place === 'found') lookInside(() => mine === asked);
}
let fileTimer;
function filesChanged() {
  clearTimeout(fileTimer);
  fileTimer = setTimeout(() => { if (tab === 'files') loadFiles().catch(() => { }); }, 150);
}
function go(where, path = '') {
  [place, at] = [where, path];
  picks.clear();
  anchor = cursor = undefined;
  if (where !== 'found') $('find-file').value = words = '';
  document.body.classList.remove('listing');
  $('entries').scrollTop = 0;
  return loadFiles();
}
async function showFile(path) {
  show('files');
  await go('home', parent(path));
  pick(path);
  $('entries').querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'center' });
}
function drawPlaces(space) {
  $('places').replaceChildren(...Object.entries(places).map(([id, [pic, label]]) =>
    dropInto(el('button', { ariaCurrent: place === id ? 'page' : null, onclick: safely(() => go(id)) }, icon(pic), label), id === 'home' ? '' : id === 'trash' ? null : undefined)), ...roomPlaces());
  if (!space) return;
  const whole = space.used + space.free;
  $('space').replaceChildren(el('progress', { max: whole, value: Math.max(space.used, whole * .012), ariaLabel: '쓴 자리' }), el('span', {}, el('strong', {}, size(space.used)), ' 씀'), el('span', {}, `${size(space.free)} 남음`));
}

// ── 그리기 ──
const sorted = () => {
  if (['recent', 'pictures', 'trash'].includes(place)) return shelf;
  const by = { name: (a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }), at: (a, b) => a.at.localeCompare(b.at), size: (a, b) => a.size - b.size, by: (a, b) => (a.by ?? '').localeCompare(b.by ?? '', 'ko') }[order.by];
  return [...shelf].sort((a, b) => b.folder - a.folder || !!a.inside - !!b.inside || (order.down ? -1 : 1) * by(a, b) || a.name.localeCompare(b.name, 'ko', { numeric: true }));
};
const tiled = () => place === 'pictures' || localStorage.grid === 'yes' && place !== 'trash';
const cards = keeper();
function drawShelf() {
  const list = sorted(), trash = place === 'trash';
  const trail = place === 'home' ? at.split('/').filter(Boolean) : [];
  $('crumbs').replaceChildren(
    el('button', { className: 'icon back', title: '앞으로 돌아가기', onclick: safely(() => trail.length ? go('home', parent(at)) : document.body.classList.add('listing')) }, icon('left')),
    ...(place === 'home' ? [dropInto(el('button', { className: 'crumb', onclick: safely(() => go('home')) }, '모든 파일'), ''),
      ...trail.map((name, i) => { const path = trail.slice(0, i + 1).join('/'); return [icon('right'), dropInto(el('button', { className: 'crumb', onclick: safely(() => go('home', path)) }, name), path)]; }).flat()]
      : [el('strong', { className: 'crumb' }, place === 'found' ? `찾은 것 ${list.length}개` : places[place][1])]));
  $('add').disabled = $('add-here').disabled = trash;
  $('as-list').hidden = $('as-grid').hidden = trash || place === 'pictures';
  $('as-list').ariaPressed = !tiled();
  $('as-grid').ariaPressed = tiled();
  $('entries').className = tiled() ? place === 'pictures' ? 'tiles photos' : 'tiles' : 'list';
  const out = [];
  if (!list.length) out.push(nothing());
  else if (!tiled()) out.push(heads(trash));
  let on;
  for (const e of list) {
    if (place === 'pictures' && day(e.at) !== on) out.push(el('h3', {}, on = day(e.at)));
    out.push(cards.keep(`${place} ${idOf(e)}`, JSON.stringify([e, tiled(), daysAgo(e.at)]), () => tiled() ? tile(e) : line(e)));
  }
  sync($('entries'), out);
  drawPicks();
}
function heads(trash) {
  const head = (by, label) => ['recent', 'trash'].includes(place) ? el('span', {}, label)
    : el('button', { ariaPressed: order.by === by, onclick: () => { order.down = order.by === by && !order.down; order.by = by; localStorage.order = JSON.stringify(order); drawShelf(); } }, label, order.by === by && icon(order.down ? 'down' : 'up'));
  return el('div', { className: 'heads' }, el('span', { className: 'tickbox' }, checkbox('모두 고르기', () => { picks.size === shelf.length ? picks.clear() : shelf.forEach(e => picks.add(idOf(e))); drawPicks(); })),
    head('name', '이름'), head('at', trash ? '지운 때' : '바꾼 때'), head('by', trash ? '지운 사람' : '바꾼 사람'), head('size', '크기'));
}
const checkbox = (label, work) => el('input', { type: 'checkbox', tabIndex: -1, ariaLabel: label, onclick: event => { event.stopPropagation(); work(event); } });
const where = e => ['recent', 'found', 'trash'].includes(place) && el('small', {}, parent(e.path) || '모든 파일', e.inside && el('b', { className: 'inside' }, '내용에서 찾음'));
function line(e) {
  return alive(e, el('div', { className: 'entry' }, el('span', { className: 'tickbox' }, checkbox(`${e.name} 고르기`, () => toggle(idOf(e)))),
    el('span', { className: 'title' }, sheetIcon(e.name, e.folder), el('span', {}, el('strong', {}, e.name), where(e))),
    el('span', {}, when(e.at)), el('span', {}, e.by ?? ''), el('span', { className: 'number' }, e.folder && place !== 'trash' ? `${e.items}개` : size(e.size)),
    el('button', { className: 'icon', tabIndex: -1, title: '더 보기', onclick: event => { event.stopPropagation(); fileMenu(e, event.currentTarget); } }, icon('more'))));
}
function tile(e) {
  const seen = !e.folder && picture(e.name) && e.size < 4e7;
  return alive(e, el('div', { className: 'entry' }, checkbox(`${e.name} 고르기`, () => toggle(idOf(e))),
    el('span', { className: 'sample' }, seen ? el('img', { src: `${url(e.path)}&show=true&v=${Date.parse(e.at)}`, alt: '', loading: 'lazy', draggable: false }) : place !== 'trash' && drawn(e) ? paper(e) : sheetIcon(e.name, e.folder)),
    el('strong', {}, e.name), el('small', {}, e.inside ? el('b', { className: 'inside' }, '내용에서 찾음') : e.folder ? `${e.items}개` : `${brief(e.at)}, ${size(e.size)}`)));
}
/** 고르기, 열기, 오른쪽 클릭, 끌기를 붙임. */
let made = 0;
function alive(e, node) {
  const id = idOf(e);
  Object.assign(node, { role: 'option', id: `entry-${++made}`, title: e.name, draggable: place !== 'trash' });
  node.setAttribute('role', 'option');
  node.dataset.id = id;
  node.onclick = event => {
    if (touch.matches && !picks.size) return safely(open_)(e);
    if (event.shiftKey && anchor) range(id);
    else if (event.metaKey || event.ctrlKey || touch.matches) toggle(id);
    else pick(id);
  };
  node.ondblclick = () => safely(open_)(e);
  node.oncontextmenu = event => { event.preventDefault(); event.stopPropagation(); if (!picks.has(id)) pick(id); fileMenu(e, event); };
  node.ondragstart = event => {
    if (!picks.has(id)) pick(id);
    event.dataTransfer.setData('application/x-moa', JSON.stringify(chosen().map(e => e.path)));
    event.dataTransfer.effectAllowed = 'move';
  };
  return e.folder && place !== 'trash' ? dropInto(node, e.path) : node;
}
/** 끌어온 파일을 이 자리로 옮김. to가 null이면 휴지통. */
function dropInto(node, to) {
  if (to === undefined) return node;
  const ours = event => [...event.dataTransfer.types].includes('application/x-moa');
  node.ondragover = event => { if (ours(event)) { event.preventDefault(); node.classList.add('into'); } };
  node.ondragleave = () => node.classList.remove('into');
  node.ondrop = event => {
    node.classList.remove('into');
    if (!ours(event)) return;
    event.preventDefault();
    const paths = JSON.parse(event.dataTransfer.getData('application/x-moa')).filter(path => path !== to);
    if (paths.length) safely(to === null ? bin : moveTo)(paths, to);
  };
  return node;
}
function nothing() {
  const [pic, title, text] = {
    home: at ? ['folder', '빈 폴더입니다', '파일을 여기로 끌어다 놓거나 추가하기를 눌러 주세요.'] : ['upload', '함께 쓸 파일을 넣어 보세요', '파일이나 폴더를 여기로 끌어다 놓으면 모두에게 보입니다.'],
    recent: ['clock', '최근에 바뀐 파일이 없습니다', '파일을 올리면 새것부터 여기에 모입니다.'], pictures: ['image', '아직 사진이 없습니다', '사진을 올리면 날짜별로 여기에 모입니다.'],
    trash: ['trash', '휴지통이 비어 있습니다', '지운 파일은 여기에 30일 동안 있다가 없어집니다.'], found: ['search', '찾은 파일이 없습니다', '이름의 다른 부분으로 찾아 보세요.'],
  }[place];
  return el('div', { className: 'nothing' }, icon(pic), el('strong', {}, title), el('p', {}, text));
}

// ── 고르기 ──
function pick(id) { picks.clear(); picks.add(id); anchor = cursor = id; drawPicks(); }
function toggle(id) { picks.has(id) ? picks.delete(id) : picks.add(id); anchor = cursor = id; drawPicks(); }
function range(id) {
  const ids = sorted().map(idOf), [a, b] = [ids.indexOf(anchor), ids.indexOf(id)].sort((x, y) => x - y);
  picks.clear();
  ids.slice(Math.max(a, 0), b + 1).forEach(i => picks.add(i));
  cursor = id;
  drawPicks();
}
function drawPicks() {
  for (const node of $('entries').querySelectorAll('.entry')) {
    const on = picks.has(node.dataset.id);
    node.ariaSelected = String(on);
    node.querySelector('input').checked = on;
    if (node.dataset.id === cursor) $('entries').setAttribute('aria-activedescendant', node.id);
  }
  const all = $('entries').querySelector('.heads input'), list = chosen(), trash = place === 'trash';
  if (all) { all.checked = picks.size > 0 && picks.size === shelf.length; all.indeterminate = picks.size > 0 && picks.size < shelf.length; }
  $('entries').classList.toggle('picking', picks.size > 0);
  $('picked').replaceChildren(...(list.length ? [el('button', { className: 'icon', title: '고르기 풀기', onclick: () => { picks.clear(); drawPicks(); } }, icon('close')), el('strong', {}, `${list.length}개 고름`),
    ...actions(list).filter(Boolean).map(([pic, label, work, danger]) => el('button', { className: danger ? 'danger' : '', onclick: safely(work) }, icon(pic), label))] : [el('span', {}, trash ? '지운 파일은 30일이 지나면 없어집니다.' : inShort())]));
  $('picked').className = list.length ? 'some' : '';
  drawDetail();
}
function inShort() {
  const folders = shelf.filter(e => e.folder).length, files = shelf.length - folders;
  if (place === 'pictures') return files ? `사진 ${files}장` : '';
  return [folders && `폴더 ${folders}개`, files && `파일 ${files}개, ${size(shelf.reduce((sum, e) => sum + e.size, 0))}`].filter(Boolean).join(', ');
}
/** 고른 것에 할 수 있는 일. 위쪽 띠와 오른쪽 클릭이 함께 씀. */
function actions(list, whole) {
  const [one] = list, single = list.length === 1, paths = list.map(e => e.path);
  if (place === 'trash') return [['restore', '제자리로', () => putBack(list)], state.me.owner && ['close', '아주 지우기', () => forget(list), true]];
  return [
    whole && single && [one.folder ? 'folder' : 'image', '열기', () => open_(one)],
    ['download', '받기', () => fetchAll(list)],
    list.every(e => !e.folder) && ['chat', '대화로 보내기', () => sendToChat(list)],
    whole && single && !one.folder && ['link', '주소로 보내기', () => sendByLink(one)],
    whole && single && place !== 'home' && ['folder', '들어 있는 폴더 보기', () => showFile(one.path)],
    whole && null,
    single && ['edit', '이름 바꾸기', () => rename(one)],
    ['move', '옮기기', () => moveDialog(paths)],
    whole && single && !one.folder && ['copy', '하나 더 베끼기', async () => { const { path } = await api('POST', `/api/copy?path=${q(one.path)}`); await loadFiles(); pick(path); }],
    whole && single && ['info', one.folder ? '자세히' : '자세히, 예전 것 보기', () => { $('detail').hidden = false; localStorage.detail = 'yes'; drawDetail(); }],
    whole && single && atHome && state.me.owner && ['mac', '파인더에서 보기', () => native('reveal', { path: one.path })],
    whole && null,
    ['trash', '지우기', () => bin(paths), true],
  ];
}
const fileMenu = (e, spot) => { if (!picks.has(idOf(e))) pick(idOf(e)); menu(spot, actions(chosen(), true).filter(item => item !== false && item !== undefined)); };

$('entries').addEventListener('click', event => { if (event.target === $('entries')) { picks.clear(); drawPicks(); } });
$('entries').addEventListener('contextmenu', event => { if (event.target.closest('.entry')) return; event.preventDefault(); if (place !== 'trash') menu(event, adding()); });
$('entries').addEventListener('keydown', event => {
  if (event.target.closest('.heads')) return;
  const list = sorted(), i = list.findIndex(e => idOf(e) === cursor), e = list[i];
  const wide = tiled() ? Math.max(1, getComputedStyle($('entries')).gridTemplateColumns.split(' ').length) : 1;
  const step = { ArrowDown: wide, ArrowUp: -wide, ArrowRight: tiled() ? 1 : 0, ArrowLeft: tiled() ? -1 : 0, Home: -1e9, End: 1e9 }[event.key];
  const command = event.metaKey || event.ctrlKey;
  if (step && !command) {
    const to = list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + step))];
    if (!to) return;
    event.shiftKey && anchor ? range(idOf(to)) : pick(idOf(to));
    $('entries').querySelector(`[data-id="${CSS.escape(idOf(to))}"]`)?.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Enter' && e) safely(open_)(e);
  else if (event.key === ' ' && e) { if (!e.folder && place !== 'trash') lookAt(e); }
  else if (command && event.key === 'a') { shelf.forEach(e => picks.add(idOf(e))); drawPicks(); }
  else if (command && event.key === 'ArrowUp' && at) safely(go)('home', parent(at));
  else if (command && event.key === 'ArrowDown' && e) safely(open_)(e);
  else if ((event.key === 'Delete' || command && event.key === 'Backspace') && picks.size && place !== 'trash') safely(bin)(chosen().map(e => e.path));
  else if (event.key === 'F2' && picks.size === 1 && place !== 'trash') rename(chosen()[0]);
  else if (event.key === 'Escape' && picks.size) { picks.clear(); drawPicks(); }
  else return;
  event.preventDefault();
});

// ── 열기 ──
async function open_(e) {
  if (place === 'trash') return notice('휴지통에 있는 것은 제자리로 돌린 다음 열 수 있습니다.');
  return e.folder ? go('home', e.path) : lookAt(e);
}
function lookAt(e) {
  const list = sorted().filter(e => !e.folder);
  look(list.map(e => ({ name: e.name, url: url(e.path), note: `${size(e.size)}, ${e.by ? `${e.by}, ` : ''}${when(e.at)}`,
    actions: [['chat', '대화로 보내기', () => sendToChat([e])], ['download', '받기', () => get(url(e.path))]] })), list.findIndex(x => x.path === e.path)); // 목록을 새로 받으면 같은 파일도 다른 것이 되므로 자리로 찾음
}
function fetchAll(list) {
  if (list.length === 1 && !list[0].folder) return get(url(list[0].path));
  const address = `/api/zip?${list.map(e => `path=${q(e.path)}`).join('&')}`;
  if (address.length > 60000 || list.length > 500) throw new Error('한 번에 받기에는 너무 많습니다. 나누어 받거나 폴더째 받아 주세요.');
  return get(address);
}
const sendToChat = list => pickRooms(async to => {
  for (const id of to) for (const e of list) await api('POST', `/api/rooms/${id}/messages`, { file: e.path, text: '' });
  notice(`${to.length}곳에 보냈습니다.`, '대화 보기', async () => { show('chat'); await openRoom(to[0]); });
});

// ── 바꾸기 ──
function named(name) {
  if (/[/\\]/.test(name)) throw new Error('이름에는 빗금(/, \\)을 쓸 수 없습니다.');
  if (name.startsWith('.')) throw new Error('이름은 점으로 시작할 수 없습니다.');
  return name;
}
const newFolder = () => ask('새 폴더', '폴더 이름', '새 폴더', '만들기', async name => {
  const { path } = await api('POST', `/api/folders?path=${q(join(place === 'home' ? at : '', named(name)))}`);
  if (place !== 'home') await go('home'); else await loadFiles();
  pick(path);
});
const rename = e => ask('이름 바꾸기', '이름', e.name, '바꾸기', async name => {
  const { path } = await api('POST', '/api/move', { from: e.path, to: join(parent(e.path), named(name)) });
  await loadFiles();
  pick(path);
  if (!e.folder && tail(name) !== tail(e.name)) notice('파일 종류를 나타내는 끝 글자가 바뀌었습니다. 안 열리면 이름을 되돌려 주세요.');
});
async function moveTo(paths, folder) {
  const done = [];
  let why;
  for (const path of paths) {
    if (parent(path) === folder) continue;
    try { done.push([path, (await api('POST', '/api/move', { from: path, to: join(folder, last(path)) })).path]); }
    catch (error) { why = `${last(path)}: ${error.message}`; }
  }
  picks.clear();
  await loadFiles();
  if (why) notice(done.length ? `${done.length}개는 옮겼고, 옮기지 못한 것이 있습니다. ${why}` : `옮기지 못했습니다. ${why}`, null, null, true);
  else if (done.length) notice(`${done.length}개를 옮겼습니다: ${last(folder) || '모든 파일'}`, '되돌리기', async () => { for (const [from, to] of done) await api('POST', '/api/move', { from: to, to: from }); await loadFiles(); });
}
/** 어느 폴더로 옮길지 고르는 창. */
function moveDialog(paths) {
  let here_ = place === 'home' ? at : '';
  const list = el('ul', { className: 'rows folders' }), path_ = el('div', { className: 'trail' });
  const draw = safely(async () => {
    const inside_ = (await api('GET', `/api/files?path=${q(here_)}`)).filter(e => e.folder && !paths.includes(e.path));
    const steps = here_.split('/').filter(Boolean);
    const to = path => () => { here_ = path; draw(); };
    path_.replaceChildren(el('button', { type: 'button', onclick: to('') }, '모든 파일'), ...steps.flatMap((name, i) => [icon('right'), el('button', { type: 'button', onclick: to(steps.slice(0, i + 1).join('/')) }, name)]));
    list.replaceChildren(...(inside_.length ? inside_.map(e => el('li', {}, el('button', { type: 'button', className: 'open grow', onclick: to(e.path) }, sheetIcon('', true), e.name, icon('right')))) : [el('li', { className: 'none' }, '이 안에는 폴더가 없습니다.')]));
  });
  draw();
  return sheet({ title: paths.length === 1 ? `어디로 옮길까요?` : `${paths.length}개를 어디로 옮길까요?`, body: [path_, list], ok: '여기로 옮기기', work: () => moveTo(paths, here_) });
}
async function bin(paths) {
  for (const path of paths) await api('DELETE', `/api/files?path=${q(path)}`);
  const ids = (await api('GET', '/api/trash')).filter(t => paths.includes(t.path)).slice(0, paths.length).map(t => t.id);
  picks.clear();
  await loadFiles();
  notice(paths.length === 1 ? `휴지통에 넣었습니다: ${last(paths[0])}` : `${paths.length}개를 휴지통에 넣었습니다.`, '되돌리기', async () => { for (const id of ids) await api('POST', `/api/trash/${id}`); await loadFiles(); });
}
async function putBack(list) {
  for (const t of list) await api('POST', `/api/trash/${t.id}`);
  picks.clear();
  await loadFiles();
  notice(`${list.length}개를 제자리로 돌렸습니다.`, list.length === 1 ? '보기' : undefined, () => showFile(list[0].path));
}
const forget = list => sheet({
  title: list.length === 1 ? '아주 지울까요?' : `${list.length}개를 아주 지울까요?`, body: el('p', {}, list.length === 1 ? `${list[0].name}: 다시 되돌릴 수 없습니다.` : '다시 되돌릴 수 없습니다.'), ok: '아주 지우기', danger: true,
  work: async () => { for (const t of list) await api('DELETE', `/api/trash/${t.id}`); picks.clear(); await loadFiles(); },
});

// ── 자세히 ──
let detailed = 0;
async function drawDetail() {
  const open = !$('detail').hidden, list = chosen(), [e] = list, mine = ++detailed;
  $('detail-toggle').ariaPressed = open;
  if (!open) return;
  const top = el('header', { className: 'top' }, el('strong', {}, '자세히'), el('button', { className: 'icon', title: '닫기', onclick: () => $('detail-toggle').click() }, icon('close')));
  if (list.length !== 1 || place === 'trash')
    return $('detail').replaceChildren(top, el('p', { className: 'none' }, list.length > 1 ? `${list.length}개, 모두 ${size(list.reduce((sum, e) => sum + e.size, 0))}` : '파일을 하나 고르면 여기에 자세히 나옵니다.'));
  const [versions, links] = e.folder ? [[], []] : await Promise.all([api('GET', `/api/versions?path=${q(e.path)}`).catch(() => []), api('GET', `/api/links?path=${q(e.path)}`).catch(() => [])]);
  if (mine !== detailed) return;
  const pair = (name, value) => [el('dt', {}, name), el('dd', {}, value)];
  $('detail').replaceChildren(top, el('div', { className: 'scroll' },
    el('div', { className: 'card' }, !e.folder && picture(e.name) && e.size < 4e7 ? el('button', { className: 'sample', onclick: () => lookAt(e), ariaLabel: '크게 보기' }, el('img', { src: `${url(e.path)}&show=true&v=${Date.parse(e.at)}`, alt: '' })) : drawn(e) ? el('button', { className: 'sample', onclick: () => lookAt(e), ariaLabel: '크게 보기' }, paper(e)) : sheetIcon(e.name, e.folder), el('h2', {}, e.name)),
    el('dl', {}, pair('종류', e.folder ? '폴더' : kindOf(e.name).label), pair('크기', e.folder ? `${e.items}개 들어 있음` : size(e.size)), pair('바꾼 때', when(e.at)), e.by && pair('바꾼 사람', e.by), pair('있는 곳', parent(e.path) || '모든 파일')),
    links.length > 0 && [el('h3', {}, '주소로 보낸 것'), linkRows(links)],
    versions.length > 0 && [el('h3', {}, '예전 것'), el('ul', { className: 'rows' }, versions.map(v => el('li', {}, icon('clock'), el('span', { className: 'grow' }, el('strong', {}, when(v.at)), el('small', {}, size(v.size))),
      el('button', { className: 'icon', title: '이 예전 것 받기', onclick: () => get(url(e.path, v.id)) }, icon('download')),
      el('button', { className: 'icon', title: '이 예전 것으로 되돌리기', onclick: () => sheet({ title: '예전 것으로 되돌릴까요?', body: el('p', {}, '지금 것도 예전 것으로 남으므로 다시 돌아올 수 있습니다.'), ok: '되돌리기', work: async () => { await api('POST', `/api/restore?path=${q(e.path)}&version=${v.id}`); await loadFiles(); notice('되돌렸습니다.'); } }) }, icon('restore')))))]));
}
$('detail').hidden = localStorage.detail !== 'yes' || innerWidth < 1000;
$('detail-toggle').onclick = () => { $('detail').hidden = !$('detail').hidden; localStorage.detail = $('detail').hidden ? 'no' : 'yes'; drawDetail(); };
$('as-list').onclick = () => { localStorage.grid = 'no'; drawShelf(); };
$('as-grid').onclick = () => { localStorage.grid = 'yes'; drawShelf(); };
let lookTimer;
$('find-file').addEventListener('input', () => {
  clearTimeout(lookTimer);
  lookTimer = setTimeout(safely(async () => {
    const now = $('find-file').value.trim();
    if (!now) return place === 'found' && go('home');
    words = now;
    await go('found');
  }), 200);
});
$('find-file').addEventListener('keydown', event => { if (event.key === 'Escape' && place === 'found') safely(go)('home'); });

// ── 올리기 ──
const adding = () => [['folder', '새 폴더', newFolder], null, ['upload', '파일 올리기', () => $('upload-input').click()], ['upload', '폴더 올리기', () => $('folder-input').click()]];
$('add').onclick = $('add-here').onclick = event => menu(event.currentTarget, adding());
$('upload-input').onchange = () => { const files = [...$('upload-input').files].map(file => ({ file, path: file.name })); $('upload-input').value = ''; safely(upload)(files); };
$('folder-input').onchange = () => { const files = [...$('folder-input').files].map(file => ({ file, path: file.webkitRelativePath || file.name })).filter(f => !f.path.split('/').some(part => part.startsWith('.'))); $('folder-input').value = ''; safely(upload)(files); };
droppable($('shelf'), upload);

const sending = []; // { name, size, part, state: wait|go|done|bad|stopped, why, work, stop }
async function upload(files) {
  if (!files.length) return;
  const folder = place === 'home' ? at : '';
  if (place !== 'home') await go('home');
  const there = new Set(shelf.filter(e => !e.folder).map(e => e.name.toLowerCase()));
  const same = files.filter(f => !f.path.includes('/') && there.has(f.path.normalize().toLowerCase()));
  let both = true;
  if (same.length) {
    const choice = (value, title, text) => el('label', { className: 'choice' }, el('input', { type: 'radio', name: 'same', value, checked: value === 'new' }), el('span', {}, el('strong', {}, title), el('small', {}, text)));
    const body = el('div', {}, el('p', {}, same.length === 1 ? last(same[0].path) : `${last(same[0].path)} 말고도 ${same.length - 1}개`),
      choice('new', '새것으로 바꾸기', '앞의 것은 예전 것으로 남아 언제든 되돌릴 수 있습니다.'), choice('both', '둘 다 두기', '새로 올리는 것의 이름 뒤에 번호를 붙입니다.'));
    if (!await sheet({ title: '같은 이름이 이미 있습니다', body, ok: '올리기' })) return;
    both = body.querySelector(':checked').value === 'both';
  }
  for (const { file, path } of files) sending.push({ name: last(path), size: file.size, part: 0, state: 'wait', begin(item) {
    const { done, stop } = put(`/api/files?path=${q(join(folder, path))}&unique=${both && !path.includes('/')}`, file, part => { item.part = part; soonTray(); });
    item.stop = stop;
    return done;
  } });
  $('tray').classList.remove('folded');
  pump();
}
/** 셋씩 올림. 하나가 안 돼도 나머지는 계속함. */
function pump() {
  drawTray();
  while (sending.filter(s => s.state === 'go').length < 3) {
    const item = sending.find(s => s.state === 'wait');
    if (!item) break;
    item.state = 'go';
    item.begin(item).then(() => { item.state = 'done'; }, error => { item.state = error.stopped ? 'stopped' : 'bad'; item.why = error.message; }).then(() => { pump(); filesChanged(); });
  }
  if (sending.length && sending.every(s => ['done', 'stopped'].includes(s.state))) setTimeout(() => { if (sending.every(s => ['done', 'stopped'].includes(s.state))) { sending.length = 0; drawTray(); } }, 4000);
}
let trayTimer;
const soonTray = () => { trayTimer ??= setTimeout(() => { trayTimer = undefined; drawTray(); }, 120); };
function drawTray() {
  $('tray').hidden = !sending.length;
  if (!sending.length) return;
  const left = sending.filter(s => ['wait', 'go'].includes(s.state)), bad = sending.filter(s => s.state === 'bad');
  const whole = sending.reduce((sum, s) => sum + s.size, 0) || 1, sent = sending.reduce((sum, s) => sum + (s.state === 'done' ? s.size : s.size * s.part), 0);
  const word = { wait: '기다리는 중', done: '올림', stopped: '그만둠' };
  const rank = { bad: 0, go: 1, wait: 2, done: 3, stopped: 4 };
  $('tray').replaceChildren(
    el('header', {}, el('strong', {}, left.length ? `${left.length}개 올리는 중` : bad.length ? `${bad.length}개를 올리지 못했습니다` : '모두 올렸습니다'),
      el('button', { className: 'icon', title: '접기', onclick: () => $('tray').classList.toggle('folded') }, icon('down')),
      !left.length && el('button', { className: 'icon', title: '닫기', onclick: () => { sending.length = 0; drawTray(); } }, icon('close'))),
    left.length > 0 && el('progress', { max: whole, value: sent, ariaLabel: '올린 만큼' }) || '',
    el('ul', { className: 'rows' }, [...sending].sort((a, b) => rank[a.state] - rank[b.state]).slice(0, 100).map(s => el('li', { className: s.state }, sheetIcon(s.name),
      el('span', { className: 'grow' }, el('strong', {}, s.name), s.state === 'go' ? el('progress', { max: 1, value: s.part }) : el('small', {}, s.state === 'bad' ? s.why : word[s.state])),
      s.state === 'bad' ? el('button', { onclick: () => { Object.assign(s, { state: 'wait', part: 0 }); pump(); } }, '다시')
        : ['go', 'wait'].includes(s.state) ? el('button', { className: 'icon', title: '그만 올리기', onclick: () => { if (s.stop) s.stop(); else { s.state = 'stopped'; pump(); } } }, icon('close')) : s.state === 'done' && icon('check')))));
}
addEventListener('beforeunload', event => { if (sending.some(s => ['wait', 'go'].includes(s.state))) event.preventDefault(); });
