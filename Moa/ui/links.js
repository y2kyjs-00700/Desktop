'use strict';
// 모아에 들어오지 않은 사람에게 파일 하나를 주소로 보내기
const lives = [[1, '하루', '오늘 바로 받을 사람에게'], [7, '이레', '며칠 안에 받을 사람에게'], [30, '한 달', '천천히 받을 사람에게']];

async function sendByLink(e) {
  if (state.me.owner && !await ready()) return;
  const body = el('div', {}, el('p', {}, el('strong', {}, e.name)), el('p', {}, '모아에 들어오지 않은 사람도 주소를 누르면 이 파일을 받을 수 있습니다. 다른 파일과 대화는 보이지 않습니다.'),
    lives.map(([days, label, text]) => el('label', { className: 'choice' }, el('input', { type: 'radio', name: 'days', value: days, checked: days === 7 }), el('span', {}, el('strong', {}, label), el('small', {}, text)))));
  const made = await sheet({ title: '주소로 보내기', body, ok: '주소 만들기', work: () => api('POST', '/api/links', { path: e.path, days: Number(body.querySelector(':checked').value) }) });
  if (made?.url) await showLink(made);
}
/** 만든 주소를 건네는 종이. 주소는 이때만 알 수 있음. */
async function showLink({ url, path, until }) {
  linksChanged();
  const name = last(path), box = el('input', { value: url, readOnly: true, ariaLabel: '파일 주소' }), said = `${state.me.name} 님이 보낸 파일입니다: ${name}`;
  const share = mac ? () => native('share', { text: `${said}\n${url}` }) : navigator.share && (() => navigator.share({ text: said, url }).catch(() => { }));
  await sheet({
    title: '이 주소를 보내세요', ok: '주소 복사', no: '닫기', wide: true, stay: true,
    body: el('div', { className: 'invite' }, qr(url), el('div', {},
      el('p', {}, el('strong', {}, name)), el('p', {}, '받은 사람은 주소를 누르고 받기만 누르면 됩니다. 옆에 있으면 아이폰 사진기로 그림을 비춰도 됩니다.'), box,
      el('p', {}, `${when(until)}까지 받을 수 있습니다. 주소를 아는 사람은 누구나 받을 수 있고, 파일을 고치면 고친 것을 받습니다. 이 주소는 다시 볼 수 없으니 지금 보내 주세요.`),
      el('div', { className: 'acts' }, el('button', { type: 'button', onclick: () => letter('', said, `${said}\n\n아래 주소를 누르고 받기를 누르면 됩니다. 따로 깔 것은 없습니다.\n\n${url}\n\n${when(until)}까지 받을 수 있습니다.\n`) }, icon('mail'), '메일로 보내기'),
        share && el('button', { type: 'button', onclick: share }, icon('send'), '다른 것으로 보내기')))),
    work: async () => { await navigator.clipboard.writeText(url); notice('주소를 복사했습니다. 보낼 곳에 붙여 넣어 주세요.'); },
  });
}

// ── 보내 둔 주소 ──
let sentLinks = [], linkBox;
const linksChanged = () => { if (tab === 'files') drawDetail(); if (tab === 'people') fillLinks(); };
/** named면 파일 이름을, 아니면 만든 사람을 앞에 적음. */
const linkRows = (all, named) => el('ul', { className: 'rows links' }, all.map(l => el('li', {}, icon('link'),
  el('span', { className: 'grow' }, el('strong', { title: l.path }, named ? last(l.path) : l.mine ? '내가 보낸 주소' : `${l.by} 님이 보낸 주소`),
    el('small', { className: l.old ? 'why' : '' }, l.old ? '주소가 바뀌어 다시 보내야 함' : `${when(l.until)}까지`, named && !l.mine && `, ${l.by} 님`)),
  l.old && el('button', { className: 'main', onclick: safely(async () => showLink(await api('POST', '/api/links', { id: l.id }))) }, '다시 만들기'),
  el('button', { onclick: safely(async () => { await api('DELETE', `/api/links/${l.id}`); linksChanged(); notice('주소를 거뒀습니다. 이제 그 주소로는 받을 수 없습니다.'); }) }, '거두기'))));
/** 사람 화면의 한 묶음. 보내 둔 것이 없으면 보이지 않음. */
function sentByLink() {
  linkBox = el('section', {});
  drawLinks();
  fillLinks();
  return linkBox;
}
function drawLinks() {
  linkBox.hidden = !sentLinks.length;
  linkBox.replaceChildren(el('h2', {}, '주소로 보낸 파일'), el('p', {}, '모아에 들어오지 않은 사람도 주소를 알면 받을 수 있습니다. 날이 지나면 저절로 멈춥니다.'), linkRows(sentLinks, true));
}
async function fillLinks() {
  sentLinks = await api('GET', '/api/links').catch(() => sentLinks);
  drawLinks();
}
