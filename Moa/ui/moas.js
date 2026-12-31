'use strict';
// 여러 모아 오가기. 맥 창에서만 씀. 들어간 모아마다 화면이 따로 켜져 있어, 어느 쪽을 보고 있어도 전화와 알림이 오고 하던 말이 이어짐.
let moaList = [], moaAnswer = () => { };
/** 창이 알려 줌: 내 모아와 들어가 있는 모아들. at은 이 화면이 보여 주는 것. */
function showMoas(list, at) {
  moaList = list.map(m => ({ ...m, now: m.id === at, name: m.id ? m.name ? `${m.name} 님의 모아` : '새로 들어간 모아' : '내 모아' }));
  $('moas').hidden = list.length < 2;
  $('moas').replaceChildren(...moaList.map(m => el('button', { type: 'button', title: m.name, ariaLabel: m.name, ariaCurrent: m.now ? 'true' : null, onclick: () => native('go', { id: m.id }) },
    m.id ? el('i', { className: 'moa', vars: { '--dye': dye(m.id) } }, [...m.name][0]) : el('i', { className: 'moa' }, icon('mac')), m.unread > 0 && !m.now && el('b', {}, m.unread > 99 ? '99+' : m.unread))));
  if (state && tab === 'people') safely(drawPeople)();
}
const enterMoa = () => {
  const box = el('textarea', { rows: 3, required: true, placeholder: 'https://', autocomplete: 'off', spellcheck: false, ariaLabel: '초대받은 주소' });
  return sheet({
    title: '초대받은 모아에 들어가기', ok: '들어가기', wide: true,
    body: el('label', { className: 'field' }, '초대받은 주소', box, el('small', {}, '메일이나 메시지로 받은 주소를 그대로 붙여 넣으세요.')),
    work: () => new Promise((done, fail) => { moaAnswer = why => why ? fail(new Error(why)) : done(); native('visit', { url: box.value }); }),
  });
};
/** 사람 화면에 나오는 목록. */
function otherMoas() {
  if (!mac) return '';
  const others = moaList.filter(m => m.id);
  const drop = m => sheet({ title: `${m.name}에서 나올까요?`, ok: '나오기', danger: true, body: el('p', {}, '이 컴퓨터에서만 지웁니다. 내가 쓴 글은 거기 남고, 다시 들어가려면 초대를 새로 받거나 이메일로 물어봐야 합니다.'), work: async () => native('forget', { id: m.id }) });
  return el('section', {}, el('h2', {}, '다른 사람의 모아'), el('p', {}, '초대받은 모아에 이 창으로 바로 들어갑니다. 여러 곳에 들어가 있어도 전화와 알림은 모두 옵니다.'),
    others.length > 0 && el('ul', { className: 'rows' }, others.map(m => el('li', {}, el('i', { className: 'moa', vars: { '--dye': dye(m.id) } }, [...m.name][0]), el('strong', { className: 'grow' }, m.name),
      el('button', { onclick: () => drop(m) }, '나오기'), m.now ? el('small', {}, '지금 보는 중') : el('button', { className: 'main', onclick: () => native('go', { id: m.id }) }, '열기')))),
    el('div', { className: 'acts' }, visiting && el('button', { onclick: () => native('go', { id: '' }) }, icon('mac'), '내 모아로 가기'), el('button', { onclick: enterMoa }, icon('link'), '초대받은 주소로 들어가기')));
}
/** 문 앞에서 고를 수 있는 다른 길. */
function drawDoorWays(code) {
  const macBrowser = !mac && /Mac/.test(navigator.platform) && !navigator.maxTouchPoints;
  $('door-ways').replaceChildren(...[
    macBrowser && code && el('button', { type: 'button', className: 'text', onclick: () => { location.href = `moa://${location.host}/#join=${code}`; } }, '이 맥에 모아가 있으면 모아 앱으로 들어가기'),
    mac && el('button', { type: 'button', className: 'text', onclick: enterMoa }, '초대받은 주소로 들어가기'),
    visiting && mac && el('button', { type: 'button', className: 'text', onclick: () => native('go', { id: '' }) }, '내 모아로 가기'),
  ].filter(Boolean));
}
native('moas');
