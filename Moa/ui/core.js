'use strict';
// 모든 화면이 함께 쓰는 것
const $ = id => document.getElementById(id);
const mac = window.webkit?.messageHandlers?.moa;
const native = (kind, data = {}) => mac?.postMessage({ kind, ...data });
const visiting = 'visiting' in document.documentElement.dataset; // 다른 사람의 모아를 이 맥의 창으로 보는 중
const atHome = mac && !visiting;
if (mac) document.documentElement.classList.add('mac'); // 창 단추 자리를 비워 둠
// 모아는 아이폰과 맥에서만 씀. 아이패드와, 데스크탑 화면으로 보는 아이폰은 둘 다 스스로 맥이라고 하므로 손가락과 크기로 가림.
const touched = !/iPhone/.test(navigator.userAgent) && navigator.maxTouchPoints > 1, small = Math.min(screen.width, screen.height) < 600;
const iphone = /iPhone/.test(navigator.userAgent) || touched && small, ipad = touched && !small;
const asApp = iphone && (navigator.standalone === true || matchMedia('(display-mode: standalone)').matches); // 홈 화면에 담은 앱
if (iphone) document.documentElement.classList.add('iphone');
let state;

/** 홈 화면의 앱이 담긴 뒤 모아의 주소가 바뀌었으면 그 새 주소. 앱은 담긴 주소에 그대로 있고, 묻는 것만 새 주소로 함. */
const roof = () => asApp && localStorage.at || '';
const badgeOf = () => roof() ? { Authorization: `Moa ${mine().pass}` } : {}; // 쿠키는 다른 주소로 가지 않아 표를 들고 감
const reach = (url, { headers, ...rest } = {}) => fetch(roof() + url, { ...rest, headers: { ...headers, ...badgeOf() }, ...roof() && { credentials: 'omit' } });
/** 그림과 영상의 주소. 새 주소의 것은 sw.js가 표를 붙여 받아 옴. */
const far = url => roof() && typeof url === 'string' && url.startsWith('/api/') ? `/far${url}` : url;

function el(tag, props = {}, ...kids) {
  const { dataset, vars, ...rest } = props;
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(rest))
    key in node && key !== 'role' ? node[key] = key === 'src' ? far(value) : value : value !== false && value != null && node.setAttribute(key, value);
  Object.assign(node.dataset, dataset);
  for (const [key, value] of Object.entries(vars ?? {})) node.style.setProperty(key, value);
  node.append(...kids.flat(Infinity).filter(k => k !== null && k !== undefined && k !== false && k !== ''));
  return node;
}

const lines = {
  chat: '<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.3 0-2.5-.3-3.6-.8L4 19.5l1.4-4.2A7.5 7.5 0 1 1 20 11.5z"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2.2 2.3h7.2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  people: '<circle cx="9" cy="8.5" r="3.3"/><path d="M3 19c.4-3.3 2.8-5 6-5s5.600 1.700 6 5"/><path d="M15.500 5.600a3.200 3.200 0 0 1 0 5.900M17.600 14.400c2 .6 3.100 2.200 3.400 4.600"/>',
  compose: '<path d="M12.500 5H7a2.500 2.500 0 0 0-2.500 2.500V17A2.500 2.500 0 0 0 7 19.500h9.500A2.500 2.500 0 0 0 19 17v-5.500"/><path d="m10 14 .5-2.800 7.300-7.300a1.600 1.600 0 0 1 2.300 2.300L12.800 13.500z"/>',
  search: '<circle cx="10.800" cy="10.800" r="6.300"/><path d="m15.500 15.500 4.500 4.500"/>',
  left: '<path d="m14.500 5.500-6.500 6.500 6.500 6.500"/>', right: '<path d="m9.500 5.500 6.500 6.500-6.500 6.500"/>', down: '<path d="m5.500 9.500 6.500 6.500 6.500-6.500"/>', up: '<path d="m5.500 14.500 6.500-6.500 6.500 6.500"/>',
  info: '<circle cx="12" cy="12" r="8.500"/><path d="M12 11.200v5M12 7.900v.1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="m6.500 6.500 11 11M17.500 6.500l-11 11"/>', check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
  checks: '<path d="m2.500 12.800 4 4L15 8M11.500 16.200l.6.6L21 8"/>', clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.200V12l3.200 2"/>',
  smile: '<circle cx="12" cy="12" r="8.500"/><path d="M8.300 14.200c.9 1.300 2.200 2 3.700 2s2.800-.7 3.700-2M9.200 9.700v.1M14.800 9.700v.1"/>',
  send: '<path d="M5 12h9M4.500 5l15.500 7-15.500 7 2-7z"/>', more: '<path d="M6 12v.1M12 12v.1M18 12v.1" stroke-width="2.600"/>',
  reply: '<path d="M9.500 6.500 4.500 11.500l5 5M5 11.500h8.500a6 6 0 0 1 6 6"/>', copy: '<rect x="8.500" y="8.500" width="11" height="11" rx="2"/><path d="M15.500 8.500v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
  edit: '<path d="m5 19 .8-4L15.900 4.900a2.200 2.200 0 0 1 3.200 3.200L9 18.200z"/>', trash: '<path d="M4.500 7h15M9.500 7V5h5v2M6.500 7l.8 12h9.400l.8-12M10.300 10.800v4.700M13.700 10.800v4.700"/>',
  download: '<path d="M12 4.500v10.500M7.500 11l4.500 4.500 4.500-4.500M5 19.500h14"/>', upload: '<path d="M12 15.500V5M7.500 9 12 4.500 16.500 9M5 19.500h14"/>',
  list: '<path d="M4.500 7h15M4.500 12h15M4.500 17h15"/>', grid: '<rect x="4.500" y="4.500" width="6.200" height="6.200" rx="1.500"/><rect x="13.300" y="4.500" width="6.200" height="6.200" rx="1.500"/><rect x="4.500" y="13.300" width="6.200" height="6.200" rx="1.500"/><rect x="13.300" y="13.300" width="6.200" height="6.200" rx="1.500"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2.200"/><circle cx="9" cy="10" r="1.500"/><path d="m5 17.500 4.500-4 3 2.500 3-3 4 3.500"/>', move: '<path d="M3.500 7.500a2 2 0 0 1 2-2h3.600l2.200 2.300h7.200a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM9 13.300h6M12.800 11l2.300 2.300-2.300 2.300"/>',
  invite: '<circle cx="10" cy="8.500" r="3.500"/><path d="M3.500 19.500c.4-3.500 3-5.300 6.500-5.300 1.500 0 2.900.3 4 1M18 13.500v6M15 16.500h6"/>', restore: '<path d="M5 6v4.500h4.500M5.300 10.300A7.500 7.500 0 1 1 5 14.500"/>',
  leave: '<path d="M13.500 5h-6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6M10.500 12H20M16.500 8.500 20 12l-3.500 3.500"/>', mute: '<path d="M6.500 16.500h11l-1.300-2.300V10a4.200 4.200 0 0 0-7-3.100M7.800 9.500v4.700l-1.300 2.300M10.500 19h3M4.500 4.500l15 15"/>',
  coin: '<circle cx="12" cy="12" r="8"/><path d="M9.500 9.500h4a1.500 1.500 0 0 1 0 3h-3a1.500 1.500 0 0 0 0 3h4M12 8v1.500M12 15.500V17"/>',
  calendar: '<path d="M5 6.500h14v12.500H5zM5 10h14M9 4v4M15 4v4"/>',
  poll: '<path d="M6 19v-7M12 19V5M18 19v-4M4 19.500h16"/>',
  news: '<path d="M5 5.500h11v13H6.500A1.500 1.500 0 0 1 5 17zM16 9.500h3V17a1.500 1.500 0 0 1-3 0zM8 9h5M8 12h5M8 15h3"/>', pin: '<path d="M9 4.500h6l-.8 5.500 3 3.500H6.800l3-3.500zM12 13.500v6"/>',
  clip: '<path d="m18.500 11-6.800 6.800a4 4 0 0 1-5.700-5.700l7.300-7.200a2.700 2.700 0 0 1 3.800 3.800l-7.200 7.200a1.300 1.300 0 0 1-1.900-1.900l6.300-6.300"/>',
  mail: '<rect x="3.500" y="5.500" width="17" height="13" rx="2.200"/><path d="m4.500 7.500 7.500 5.800 7.500-5.800"/>',
  share: '<path d="M12 14.500V4M8.500 7.200 12 3.700l3.500 3.500M8.500 10.500H7a2 2 0 0 0-2 2V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5.500a2 2 0 0 0-2-2h-1.500"/>',
  phone: '<rect x="7" y="3.500" width="10" height="17" rx="2.200"/><path d="M10.800 17.600h2.400"/>',
  mac: '<rect x="4.500" y="5.500" width="15" height="10" rx="1.800"/><path d="M2.500 18.500h19"/>', cloud: '<path d="M7.500 18.500a4 4 0 0 1-.5-8 5.500 5.500 0 0 1 10.500 1.200 3.500 3.500 0 0 1-.5 6.800z"/>', link: '<path d="M10 14a3.500 3.500 0 0 0 5 0l3-3a3.500 3.500 0 0 0-5-5l-1 1M14 10a3.500 3.500 0 0 0-5 0l-3 3a3.500 3.500 0 0 0 5 5l1-1"/>',
};
function icon(name) {
  const node = el('i', { ariaHidden: 'true' });
  node.innerHTML = `<svg viewBox="0 0 24 24">${lines[name]}</svg>`;
  return node;
}
for (const slot of document.querySelectorAll('[data-icon]')) slot.replaceWith(icon(slot.dataset.icon));

// 우리 염색 빛깔: 쪽, 홍화, 쑥, 자초, 감, 청대, 치자, 먹
const dyes = ['#2f6db5', '#c9455a', '#4b8a50', '#7d56a6', '#cf6426', '#1c8585', '#ad7a00', '#5a6b7b'];
const mixed = id => [...String(id)].reduce((sum, c) => (sum * 31 + c.codePointAt(0)) >>> 0, 7) % 7;
/** 사람마다 다른 색. 앞서 들어온 사람과 겹치면 다음 빛깔을 씀. */
function dye(id) {
  const taken = new Set();
  for (const p of state?.people ?? []) {
    let at = mixed(p.id);
    while (taken.has(at) && taken.size < 7) at = (at + 1) % 7;
    if (p.id === id) return dyes[at];
    taken.add(at);
    if (taken.size === 7) taken.clear();
  }
  return dyes[mixed(id)];
}
const face = (person, extra = '') => el('span', { className: `face ${extra}`, ariaHidden: 'true', vars: { '--dye': person ? dye(person.id) : dyes[7] } },
  person ? [...person.name][0] : '?', person?.online && el('u'));

// 파일 종류
const kinds = [
  ['image', '사진', '#ad7a00', 'png jpg jpeg gif webp heic svg bmp tiff'], ['video', '영상', '#7d56a6', 'mp4 mov m4v webm avi mkv'], ['audio', '소리', '#1c8585', 'mp3 m4a wav aac flac weba ogg'],
  ['pdf', 'PDF', '#c9455a', 'pdf'], ['doc', '문서', '#2f6db5', 'doc docx hwp hwpx pages rtf odt'], ['sheet', '표', '#4b8a50', 'xls xlsx csv numbers'], ['slide', '발표', '#cf6426', 'ppt pptx key'],
  ['zip', '압축', '#5a6b7b', 'zip 7z rar tar gz dmg pkg'], ['text', '글', '#5a6b7b', 'txt md json xml html css js ts cs swift py yml yaml log'],
];
const tail = name => name.includes('.') ? name.split('.').pop().toLowerCase() : '';
const kindOf = name => { const [id, label, color] = kinds.find(k => k[3].split(' ').includes(tail(name))) ?? ['other', '파일', '#5a6b7b']; return { id, label, color }; };
const shows = name => /\.(png|jpe?g|gif|webp|heic|mp4|m4v|mov|webm|mp3|m4a|aac|wav|weba|ogg|pdf)$/i.test(name);
const picture = name => /\.(png|jpe?g|gif|webp|heic)$/i.test(name);
function sheetIcon(name, folder) {
  const node = el('span', { className: folder ? 'kind folder' : 'kind', ariaHidden: 'true', vars: { '--dye': folder ? '#2f6db5' : kindOf(name).color } });
  node.innerHTML = folder
    ? '<svg viewBox="0 0 48 48"><path class="back" d="M5 13a4 4 0 0 1 4-4h9.500l4.500 5H39a4 4 0 0 1 4 4v4H5z"/><path class="front" d="M5 19.500h38V35a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z"/></svg>'
    : '<svg viewBox="0 0 48 48"><path class="page" d="M11 8a4 4 0 0 1 4-4h13.500L38 13.500V40a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4z"/><path class="fold" d="M28.500 4 38 13.500h-7a2.500 2.500 0 0 1-2.500-2.500z"/></svg>';
  if (!folder) node.append(el('em', {}, (tail(name) || '파일').slice(0, 4)));
  return node;
}

const q = value => encodeURIComponent(value);
const size = n => n < 1000 ? `${n}B` : n < 1e6 ? `${Math.round(n / 1e3)}KB` : n < 1e9 ? `${(n / 1e6).toFixed(1)}MB` : `${(n / 1e9).toFixed(1)}GB`;
const last = path => path.split('/').pop();
const parent = path => path.split('/').slice(0, -1).join('/');
const join = (folder, name) => folder ? `${folder}/${name}` : name;
const time = at => new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const daysAgo = at => Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 864e5);
const day = at => {
  const ago = daysAgo(at), date = new Date(at);
  return ago === 0 ? '오늘' : ago === 1 ? '어제' : ago === -1 ? '내일' : ago < 7 && ago > 0 ? date.toLocaleDateString('ko-KR', { weekday: 'long' })
    : date.toLocaleDateString('ko-KR', { year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric' });
};
const brief = at => daysAgo(at) === 0 ? time(at) : day(at);
const when = at => `${day(at)} ${time(at)}`;

// 서버에 묻기
/** signal을 주면 그것이 멈추라고 할 때 그만둠. */
async function api(method, url, body, signal) {
  let response;
  try {
    response = await reach(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal });
  } catch {
    throw new Error('모아에 닿지 않습니다. 모아가 켜져 있는지 확인해 주세요.');
  }
  const data = await response.json().catch(() => ({}));
  if (signal?.aborted) throw new Error('모아에 닿지 않습니다. 모아가 켜져 있는지 확인해 주세요.');
  if (response.ok) return data;
  if (response.status === 401 && state) leave();
  throw Object.assign(new Error(data?.error || '처리하지 못했습니다. 다시 해 주세요.'), { status: response.status });
}
const Piece = 24 * 2 ** 20;
/** 모아가 아니라 그 앞의 길(클라우드, 내 서버)이 끊겨서 온 대답인지. */
const cutOff = status => status >= 502 && status <= 504 || status >= 520 && status <= 530;
/** 올리기. 큰 파일은 나눠서 올리고, 도중에 끊기면 받은 데부터 이어 감. */
function put(url, file, progress) {
  let request, stopped = false, rest;
  const halt = () => Object.assign(new Error('취소했습니다.'), { stopped: true });
  const send = (to, body, from) => new Promise((done, fail) => {
    if (stopped) return fail(halt());
    request = new XMLHttpRequest();
    request.open('PUT', roof() + to);
    for (const [name, value] of Object.entries(badgeOf())) request.setRequestHeader(name, value);
    request.upload.onprogress = e => progress?.(file.size ? Math.min(1, (from + e.loaded) / file.size) : 1);
    request.onload = () => {
      let data = {};
      try { data = JSON.parse(request.responseText); } catch { }
      request.status === 200 ? done(data) : fail(Object.assign(new Error(data.error || '올리지 못했습니다.'), { lost: cutOff(request.status) }));
    };
    request.onerror = () => fail(Object.assign(new Error('올리다 연결이 끊겼습니다.'), { lost: true }));
    request.onabort = () => fail(halt());
    request.send(body);
  });
  const slowly = async () => {
    const { id } = await api('POST', `/api/parts?size=${file.size}`);
    let at = 0, tries = 0;
    try {
      while (at < file.size) {
        try {
          at = (await send(`/api/parts/${id}?at=${at}`, file.slice(at, at + Piece), at)).at;
          tries = 0;
        } catch (error) {
          if (!error.lost || ++tries > 12) throw error;
          await new Promise(done => { rest = done; setTimeout(done, Math.min(1000 * tries, 8000)); });
          if (stopped) throw halt();
          at = (await api('GET', `/api/parts/${id}`).catch(e => { if (e.status && !cutOff(e.status)) throw e; return { at }; })).at;
        }
      }
      return await send(`${url}&part=${id}`, null, file.size);
    } catch (error) {
      api('DELETE', `/api/parts/${id}`).catch(() => { });
      throw error;
    }
  };
  return { done: file.size > Piece ? slowly() : send(url, file, 0), stop: () => { stopped = true; rest?.(); request?.abort(); } };
}
// 버튼에 붙이는 일. 실패하면 까닭을 띄움.
const safely = work => async (...given) => {
  try { return await work(...given); } catch (error) { if (!error.stopped) notice(error.message, null, null, true); }
};
// 받기. 없어진 파일이면 화면이 넘어가지 않게 먼저 물어봄.
const get = safely(async url => {
  const response = await reach(url, { headers: { Range: 'bytes=0-0' } });
  if (!response.ok && response.status !== 416) throw new Error((await response.json().catch(() => ({}))).error || '받지 못했습니다.');
  response.body?.cancel(); // 묶어 받기는 나눠 받을 줄 몰라 통째로 오기 시작함
  if (asApp) return await saveOnPhone(url, response);
  const link = el('a', { href: url, download: '' });
  document.body.append(link);
  link.click();
  link.remove();
});

let noticeTimer;
/** stay이면 닫을 때까지 남김. 실패한 까닭은 놓치면 안 되므로 그렇게 띄움. */
function notice(text, action, work, stay) {
  const hide = () => { $('notice').hidden = true; };
  $('notice').replaceChildren(el('span', {}, text), action ? el('button', { onclick: () => { hide(); safely(work)(); } }, action) : '',
    stay ? el('button', { className: 'icon', title: '닫기', onclick: hide }, icon('close')) : '');
  $('notice').className = stay ? 'bad' : '';
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  if (!stay) noticeTimer = setTimeout(hide, action ? 7000 : 4500);
}

/** 만들어 둔 줄을 기억했다가, 내용(mark)이 그대로면 다시 씀. */
function keeper() {
  const had = new Map();
  return { had, keep(key, mark, make) {
    if (had.get(key)?.mark !== mark) had.set(key, { mark, node: make() });
    return had.get(key).node;
  } };
}

// 바뀐 것만 갈아 끼움. 그대로인 줄은 건드리지 않아 사진이 깜박이지 않음.
function sync(box, nodes) {
  let at = box.firstChild;
  for (const node of nodes) {
    if (node === at) at = at.nextSibling;
    else box.insertBefore(node, at);
  }
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}

/** 가운데 뜨는 종이. ok를 누르면 work가 끝난 뒤 닫히고(stay면 남고), 실패하면 까닭을 보이며 남음. */
function sheet({ title, body, ok, no = ok ? '취소' : '닫기', danger, work, wide, stay, open }) {
  return new Promise(done => {
    const why = el('p', { className: 'why', role: 'alert', hidden: true });
    const go = ok && el('button', { className: danger ? 'main danger' : 'main' }, ok);
    const box = el('dialog', { className: wide ? 'sheet wide' : 'sheet' }, el('form', { method: 'dialog' },
      el('h2', {}, title), body, why,
      el('div', { className: 'row' }, el('button', { type: 'button', onclick: () => box.close() }, no), go)));
    let answer;
    box.addEventListener('submit', async event => {
      event.preventDefault();
      if (!ok) return box.close();
      go.disabled = true;
      try { answer = await work?.() ?? true; if (!stay) box.close(); }
      catch (error) { why.textContent = error.message; why.hidden = false; }
      go.disabled = false;
    });
    box.addEventListener('close', () => { box.remove(); done(answer); });
    box.addEventListener('mousedown', event => { if (event.target === box) box.close(); });
    document.body.append(box);
    box.showModal();
    box.querySelector('input:not([type=checkbox]), textarea')?.select();
    open?.(box);
  });
}
function ask(title, label, value, ok, work, hint) {
  const input = el('input', { value, maxLength: 200, required: true, autocomplete: 'off' });
  return sheet({ title, ok, body: el('label', { className: 'field' }, label, input, hint && el('small', {}, hint)), work: () => {
    if (!input.value.trim()) throw new Error('적어 주세요.');
    return work(input.value.trim());
  } });
}

/** 오른쪽 클릭과 더 보기에 뜨는 목록. 항목: [그림, 이름, 할 일, 위험한지] 또는 null(줄) */
let closeMenu = () => { };
function menu(at, items, head) {
  closeMenu();
  const from = document.activeElement;
  const box = el('div', { className: 'menu', role: 'menu' }, head, items.map(item => item
    ? el('button', { role: 'menuitem', className: item[3] ? 'danger' : '', onclick: () => { closeMenu(); safely(item[2])(); } }, icon(item[0]), item[1]) : el('hr')));
  document.body.append(box);
  const area = at instanceof Element ? at.getBoundingClientRect() : { left: at.clientX, right: at.clientX, top: at.clientY, bottom: at.clientY };
  const { offsetWidth: w, offsetHeight: h } = box;
  box.style.left = `${Math.max(8, Math.min(area.left, innerWidth - w - 8))}px`;
  box.style.top = `${area.bottom + h + 12 > innerHeight ? Math.max(8, area.top - h - 4) : area.bottom + 4}px`;
  const outside = event => { if (!box.contains(event.target)) closeMenu(); };
  const keys = event => {
    const all = [...box.querySelectorAll('button')], i = all.indexOf(document.activeElement);
    if (event.key === 'Escape') closeMenu();
    else if (event.key === 'ArrowDown') all[(i + 1) % all.length].focus();
    else if (event.key === 'ArrowUp') all[(i - 1 + all.length) % all.length].focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  addEventListener('mousedown', outside, true);
  addEventListener('keydown', keys, true);
  addEventListener('blur', closeMenu);
  closeMenu = () => {
    closeMenu = () => { };
    removeEventListener('mousedown', outside, true);
    removeEventListener('keydown', keys, true);
    box.remove();
    from?.focus?.({ preventScroll: true });
  };
  box.querySelector('button')?.focus();
}

// 아이폰은 꾹 눌러도 오른쪽 클릭 신호를 주지 않으므로 대신 보냄.
if ('ongesturestart' in window) {
  let press, pressed = false;
  document.addEventListener('touchstart', event => {
    clearTimeout(press);
    const { target, touches: [{ clientX, clientY }, second] } = event;
    if (!second) press = setTimeout(() => { pressed = true; target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY })); }, 480);
  }, { passive: true });
  document.addEventListener('touchmove', () => clearTimeout(press), { passive: true });
  document.addEventListener('touchend', event => { clearTimeout(press); if (pressed) event.preventDefault(); pressed = false; }, { passive: false });
}

/** 크게 보기. list: [{ name, url, note, actions: [[그림, 이름, 할 일]] }] */
function look(list, at) {
  const box = el('dialog', { className: 'look' });
  const draw = async () => {
    const { name, url, note, actions } = list[at], kind = kindOf(name).id, big = `${url}&show=true`;
    const stage = el('div', { className: 'stage' });
    if (kind === 'image' && shows(name)) stage.append(el('img', { src: big, alt: name }));
    else if (kind === 'video' && shows(name)) stage.append(el('video', { src: big, controls: true, autoplay: true }));
    else if (kind === 'audio' && shows(name)) stage.append(sheetIcon(name), el('audio', { src: big, controls: true, autoplay: true }));
    else if (kind === 'pdf') stage.append(el('iframe', { src: big, title: name }));
    else if (kind === 'text' || tail(name) === 'csv') showText(stage, name, url);
    else if (papered(name) && url.startsWith('/api/download?')) showPaper(stage, name, url);
    else stage.append(sheetIcon(name), el('p', {}, '이 종류는 미리 볼 수 없습니다. 받아서 열어 주세요.'));
    box.replaceChildren(
      el('header', {}, el('div', {}, el('strong', {}, name), el('small', {}, note)),
        actions.map(([pic, label, work]) => el('button', { className: 'icon', title: label, onclick: safely(work) }, icon(pic))),
        el('button', { className: 'icon', title: '닫기', onclick: () => box.close() }, icon('close'))),
      stage,
      list.length > 1 ? el('button', { className: 'icon prev', title: '앞의 것', disabled: at === 0, onclick: () => { at--; draw(); } }, icon('left')) : '',
      list.length > 1 ? el('button', { className: 'icon next', title: '다음 것', disabled: at === list.length - 1, onclick: () => { at++; draw(); } }, icon('right')) : '');
    stage.addEventListener('mousedown', event => { if (event.target === stage) box.close(); });
  };
  box.addEventListener('keydown', event => {
    if (event.target.closest('video, audio')) return;
    if (event.key === 'ArrowLeft' && at > 0) { at--; draw(); }
    if (event.key === 'ArrowRight' && at < list.length - 1) { at++; draw(); }
    if (event.key === ' ' && !event.target.closest('button')) { event.preventDefault(); box.close(); }
  });
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  draw();
  box.showModal();
}

/** 글 속의 주소를 누를 수 있게 함. */
function linked(text) {
  return text.split(/(https?:\/\/[^\s<>"']+[^\s<>"'.,!?)\]}])/g).map((part, i) => i % 2 ? el('a', { href: part, target: '_blank', rel: 'noreferrer noopener' }, part) : part);
}
const person = id => state.people.find(p => p.id === id);

/** 끌어다 놓기. work(파일 목록)은 폴더째 놓으면 안의 것까지 경로와 함께 받음. */
function droppable(zone, work) {
  let depth = 0;
  const files = event => [...event.dataTransfer.types].includes('Files');
  zone.addEventListener('dragenter', event => { if (files(event)) { depth++; zone.classList.add('over'); } });
  zone.addEventListener('dragleave', event => { if (files(event) && --depth <= 0) { depth = 0; zone.classList.remove('over'); } });
  zone.addEventListener('dragover', event => { if (files(event)) event.preventDefault(); });
  zone.addEventListener('drop', event => {
    if (!files(event)) return;
    event.preventDefault();
    depth = 0;
    zone.classList.remove('over');
    const tops = [...event.dataTransfer.items].filter(i => i.kind === 'file').map(i => i.webkitGetAsEntry?.() ?? i.getAsFile());
    safely(async () => work((await Promise.all(tops.map(top => unpack(top, '')))).flat()))();
  });
}
async function unpack(top, at) {
  if (top instanceof File) return [{ file: top, path: top.name }];
  if (!top || top.name.startsWith('.')) return [];
  if (top.isFile) return [{ file: await new Promise((done, fail) => top.file(done, fail)), path: join(at, top.name) }];
  const reader = top.createReader(), all = [];
  for (let some; (some = await new Promise((done, fail) => reader.readEntries(done, fail))).length;) all.push(...some);
  return (await Promise.all(all.map(one => unpack(one, join(at, top.name))))).flat();
}
