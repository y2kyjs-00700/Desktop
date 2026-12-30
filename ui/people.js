'use strict';
// 사람, 클라우드, 초대
const people = () => [...state.people].sort((a, b) => (b.id === state.me.id) - (a.id === state.me.id) || b.online - a.online || a.name.localeCompare(b.name));
const presence = p => p.online ? '지금 들어와 있음' : p.seen ? `마지막으로 본 때 ${when(p.seen)}` : '아직 들어오지 않음';

async function drawPeople(signal) {
  $('invite').hidden = !state.me.owner;
  $('members').replaceChildren(...people().map(p => {
    const me = p.id === state.me.id;
    const more = [
      !me && ['chat', '대화하기', () => start([p.id])],
      me && ['edit', '이름과 이메일 바꾸기', () => $('me').click()],
      !me && p.email && ['mail', '메일 쓰기', () => letter(p.email, '', '')],
      state.me.owner && [me ? 'phone' : 'link', me ? '내 아이폰에서 쓰기' : '다시 들어올 주소 만들기', () => invite(p)],
      state.me.owner && !me && null,
      state.me.owner && !me && ['leave', '내보내기', () => expel(p), true],
    ].filter(item => item !== false);
    return el('div', { className: 'person', oncontextmenu: event => { event.preventDefault(); menu(event, more); } }, face(p),
      el('button', { className: 'open', onclick: safely(() => me ? $('me').click() : start([p.id])) }, el('strong', {}, p.name, me && el('small', {}, ' 나')), el('small', { className: p.online ? 'on' : '' }, p.owner ? `주인, ${presence(p)}` : presence(p)), p.email && el('small', {}, p.email)),
      el('button', { className: 'icon', title: `${p.name}, 더 보기`, onclick: event => menu(event.currentTarget, more) }, icon('more')));
  }), state.people.length < 2 && el('p', { className: 'none' }, state.me.owner ? '아직 혼자입니다. 위의 초대하기를 눌러 함께 쓸 사람을 불러 보세요.' : '') || '');
  if (!state.me.owner) return drawGuest();
  const keep = await api('GET', '/api/keep', undefined, signal);
  if (tab !== 'people') return;
  const { cloud, road } = state, on = cloud === 'on', off = cloud === 'off';
  const outside = state.people.filter(p => p.online && p.id !== state.me.id), lost = state.people.filter(p => p.lost);
  $('desk').replaceChildren(
    el('section', {}, el('h2', {}, '밖에서 들어오는 길'),
      el('div', { className: `road ${cloud}` },
        el('div', { className: 'stop' }, icon('mac'), el('strong', {}, '이 맥'), el('small', {}, '대화와 파일이 있는 곳')),
        el('div', { className: 'way' }),
        el('div', { className: 'stop' }, icon('cloud'), el('strong', {}, road.own ? '내 서버' : '클라우드'), el('small', {}, on ? '이어져 있음' : off ? '꺼 둠' : '잇는 중')),
        el('div', { className: 'way' }),
        el('div', { className: 'stop' }, icon('people'), el('strong', {}, '밖의 사람'), el('small', {}, outside.length ? `${outside.length}명 들어와 있음` : '아무도 없음'))),
      el('p', { className: 'state', role: 'status' }, on ? `${road.own ? '내 서버' : '클라우드'}에 이어져 있습니다. 부른 사람은 어디서든 아이폰이나 맥으로 들어올 수 있습니다.`
        : off ? '클라우드를 꺼 두어 지금은 이 맥에서만 쓸 수 있습니다.' : `${road.step ?? '클라우드에 잇는 중'}입니다. 이어지면 바로 부를 수 있습니다.`.replace('%)입니다', '%)')),
      road.problem && el('p', { className: 'why' }, road.problem),
      el('div', { className: 'acts' }, off ? el('button', { className: 'main', onclick: safely(turnOn) }, icon('cloud'), '클라우드 켜기') : el('button', { className: 'main', onclick: safely(() => invite()) }, icon('invite'), '초대하기'),
        !off && el('button', { onclick: safely(() => invite(state.me)) }, icon('phone'), '내 아이폰에서 쓰기'),
        !off && el('button', { onclick: road.own ? cutRelay : turnOff }, road.own ? '내 서버 끊기' : '클라우드 끄기')),
      atHome && !off && el('label', { className: 'switch' }, el('input', { type: 'checkbox', checked: localStorage.awake !== '0', onchange: event => { localStorage.awake = event.target.checked ? '1' : '0'; stayAwake(); } }),
        el('span', {}, el('strong', {}, '전원에 꽂혀 있으면 잠들지 않기'), el('small', {}, '맥이 잠들면 밖에서 들어올 수 없습니다. 화면은 꺼져도 됩니다. 덮개를 닫거나 배터리로 쓸 때는 잠듭니다.')))),
    state.knocks.length > 0 && el('section', {}, el('h2', {}, '들어오려는 사람'), el('p', {}, '그 사람 화면의 번호가 이것과 같을 때만 들이세요.'),
      el('ul', { className: 'rows' }, state.knocks.map(k => el('li', {}, el('strong', { className: 'number' }, k.number), el('span', { className: 'grow' }, el('strong', {}, k.name), el('small', {}, k.email)),
        el('button', { onclick: safely(() => answerKnock(k, false)) }, '돌려보내기'), el('button', { className: 'main', onclick: safely(() => answerKnock(k, true)) }, '들이기'))))) || '',
    lost.length > 0 && on && el('section', {}, el('h2', {}, '아직 새 주소로 오지 않은 사람'),
      el('p', {}, '클라우드 주소가 바뀌었습니다. 전에 쓰던 주소를 열면 거의 다 저절로 따라옵니다. 그래도 못 들어온다고 하면 새 주소를 보내 주세요. 대화와 이름은 그대로입니다.'),
      el('ul', { className: 'rows' }, lost.map(p => el('li', {}, face(p, 'small'), el('span', { className: 'grow' }, el('strong', {}, p.id === state.me.id ? '내 다른 기기' : p.name), el('small', {}, p.email)),
        p.email && p.id !== state.me.id ? el('button', { className: 'main', onclick: safely(async () => { await sendMail(p.email, p); mailed(1); }) }, icon('mail'), '메일로 보내기') : el('button', { onclick: safely(() => invite(p)) }, '새 주소 만들기'))))) || '',
    el('section', {}, el('h2', {}, '초대'),
      el('p', {}, '아직 들어오지 않은 초대입니다. 한 번 들어온 사람은 그 뒤로 그냥 열면 되고, 기기를 바꾸면 이메일로 다시 들어옵니다.'),
      state.invites.length > 0 ? el('ul', { className: 'rows' }, state.invites.map(i => el('li', {}, icon('link'),
        el('span', { className: 'grow' }, el('strong', {}, i.member ? `${person(i.member)?.name ?? '나간 사람'} 님이 다시 들어올 주소` : i.email ?? '새 사람을 부르는 주소'), el('small', {}, i.old ? '클라우드 주소가 바뀌어 이 초대로는 들어올 수 없습니다' : `${when(i.until)}까지`)),
        i.old && i.email && el('button', { className: 'main', onclick: safely(async () => { if (!await sendMail(i.email)) return; await refresh(); mailed(1); }) }, '다시 보내기'),
        el('button', { onclick: safely(async () => { await api('DELETE', `/api/invites/${i.id}`); await refresh(); notice('초대를 거뒀습니다. 이제 그 주소로는 들어올 수 없습니다.'); }) }, '거두기')))) : el('p', {}, '지금 기다리는 초대가 없습니다.')),
    thisPhone(),
    otherMoas(),
    sentByLink(),
    keeping(keep),
    el('section', {}, el('h2', {}, '함께 쓰는 폴더'), el('p', { className: 'path' }, icon('folder'), state.folder.replace(/^\/Users\/[^/]+/, '내 폴더')),
      el('p', {}, '이 폴더에 넣은 것은 모아에 바로 나타나고, 모아에 올린 것도 이 폴더에 들어옵니다.'),
      atHome && el('div', { className: 'acts' }, el('button', { onclick: () => native('reveal', { path: '' }) }, '파인더에서 보기'))),
    el('section', { className: 'plain' }, el('details', {}, el('summary', {}, '클라우드에 대해'),
      el('p', {}, '대화와 파일은 이 맥에만 있고, 클라우드는 이어 주기만 합니다. 그래서 이 맥이 켜져 있어야 밖에서 들어올 수 있습니다. 모아 창은 닫아 두어도 됩니다.'),
      el('p', {}, '맥이 15분쯤 넘게 꺼져 있으면 클라우드가 주소를 바꿉니다. 그래서 모아는 지금 주소를 잠가서 누구나 쓰는 알림판 몇 곳(노스트르)에 적어 둡니다. 풀 수 있는 것은 들어와 있는 사람의 기기뿐이고, 전에 쓰던 주소를 열면 그것을 보고 새 주소로 옮겨 갑니다. 이름, 대화, 파일은 적지 않습니다.'),
      el('p', {}, '길은 클라우드플레어라는 회사가 무료로 빌려주는 것을 씁니다. 오가는 것은 잠겨서 가지만 그 회사를 거쳐 갑니다. 무료라서 가끔 끊길 수 있고, 끊기면 모아가 알아서 다시 잇습니다.'),
      !road.own && el('p', {}, '내 서버가 있으면 그것으로 이을 수도 있습니다. ', el('button', { className: 'text', onclick: setRelay }, '내 서버로 잇기')))));
}
/** 내 이메일 계정 클라우드에 한 벌 더 두기. */
function keeping({ places, at, last, count, working, problem }) {
  const set = place => safely(async () => { await api('PUT', '/api/keep', { place }); await refresh(); }), called = p => el('span', { className: 'grow' }, el('strong', {}, p.service), p.account && el('small', {}, p.account));
  const mine = places.find(p => p.id === at);
  return el('section', {}, el('h2', {}, '내 클라우드에 보관'),
    at ? el('p', { role: 'status' }, working ? '보관하는 중입니다.' : !last ? problem ? '아직 보관하지 못했습니다.' : '곧 보관합니다.' : problem ? `마지막으로 보관한 때는 ${when(last)}입니다.` : `${when(last)}에 모두 보관했습니다. 바뀌면 바로 다시 보관합니다.`)
      : el('p', {}, '함께 쓰는 파일과 내 대화를, 대화에 붙인 사진과 파일까지 내 이메일 계정의 클라우드에도 한 벌 둡니다. 이 맥이 고장 나도 남고, 맥이 꺼져 있을 때도 아이폰의 그 클라우드에서 볼 수 있습니다.'),
    problem && el('p', { className: 'why' }, problem),
    at ? el('ul', { className: 'rows' }, el('li', {}, icon('cloud'), mine ? called(mine) : el('strong', { className: 'grow' }, '이 맥에서 끊긴 클라우드'), el('small', {}, `${count.toLocaleString()}개, 모아 보관 폴더`), el('button', { onclick: set('') }, '그만 보관하기')))
      : places.length ? el('ul', { className: 'rows' }, places.map(p => el('li', {}, icon('cloud'), called(p), el('button', { onclick: set(p.id) }, '여기에 보관하기'))))
        : el('p', {}, '이 맥에 이어진 클라우드가 없습니다. 시스템 설정 맨 위의 내 이름에서 아이클라우드 드라이브를 켜거나, 원드라이브나 구글 드라이브를 깔고 이메일로 들어가면 여기에 나타납니다.'));
}
function drawGuest() {
  const owner = state.people.find(p => p.owner);
  $('desk').replaceChildren(el('section', { className: 'guest' }, face(owner, 'big'), el('h2', {}, `${owner?.name ?? '주인'} 님의 모아`),
    el('p', {}, `여기서 나눈 대화와 올린 파일은 ${owner?.name ?? '주인'} 님의 맥에 들어 있습니다. 그 맥이 꺼져 있으면 들어올 수 없습니다.`),
    owner && owner.id !== state.me.id && el('div', { className: 'acts' }, el('button', { className: 'main', onclick: safely(() => start([owner.id])) }, '대화하기'))), thisPhone(), otherMoas(), sentByLink());
}

// ── 초대와 연결 ──
$('invite').onclick = safely(() => invite());
const turnOn = async () => { await api('PUT', '/api/cloud', { on: true }); await refresh(); stayAwake(); };
const turnOff = () => sheet({
  title: '클라우드를 끌까요?', ok: '끄기', danger: true, body: el('p', {}, '밖에 있는 사람이 모두 끊깁니다. 다시 켜면 쓰던 대로 들어올 수 있습니다.'),
  work: async () => { await api('PUT', '/api/cloud', { on: false }); await refresh(); stayAwake(); },
});
/** 클라우드에 이어질 때까지 기다림. 그만두면 거짓. */
async function ready() {
  if (state.cloud === 'off') await turnOn();
  if (state.cloud === 'on') return true;
  const said = el('p', { role: 'status' }), why = el('p', { className: 'why' });
  let look;
  await sheet({ title: '클라우드에 잇고 있습니다', no: '그만두기', body: [el('div', { className: 'walking' }), said, why], open: box => {
    look = () => {
      said.textContent = `${state.road?.step ?? '클라우드에 잇는 중'}입니다. 처음에는 10초쯤 걸립니다.`.replace('%)입니다', '%)');
      why.textContent = state.road?.problem ?? '';
      if (state.cloud === 'on') box.close();
    };
    watching.add(look);
    look();
  } });
  watching.delete(look);
  return state.cloud === 'on';
}
/** 메일 쓰기 창을 엶. 보내는 것은 그 사람이 늘 쓰는 메일로 함. */
function letter(to, title, text) {
  const url = `mailto:${encodeURIComponent(to).replace('%40', '@')}?subject=${q(title)}&body=${q(text)}`;
  if (mac) native('mail', { url }); else location.href = url;
}
const site = url => new URL(url).origin;
/** 이메일로 부름. 이미 있는 사람(p)이면 다시 들어올 주소를 보냄. 메일을 쓰지 않았으면 거짓. */
async function sendMail(email, p) {
  const make = who => api('POST', `/api/invites?email=${q(email)}${who ? `&member=${who.id}` : ''}`);
  let { url, taken } = await make(p);
  if (taken) {
    // 새 사람인 줄 알고 불렀는데 누가 이미 그 이메일을 쓰고 있음. 그냥 보내면 받은 사람이 그 사람으로 들어옴.
    if (!await sheet({ title: `${taken.name} 님이 쓰고 있는 이메일입니다`, ok: `${taken.name} 님에게 보내기`, body: [
      el('p', {}, `${email} 주소는 이미 들어와 있는 ${taken.name} 님의 것으로 적혀 있습니다. 메일을 보내면 받은 사람은 ${taken.name} 님으로 들어오고, ${taken.name} 님의 대화를 함께 보게 됩니다.`),
      el('p', {}, `부르려는 사람이 ${taken.name} 님이 아니면 보내지 말고, 먼저 ${taken.name} 님에게 이메일을 바로 적어 달라고 하세요.`)] })) return false;
    p = taken;
    ({ url } = await make(p));
  }
  letter(email, `${state.me.name} 님의 모아`, p ? `${p.name} 님, 아래 주소를 누르면 모아에 바로 들어옵니다. 대화와 이름은 그대로입니다.\n\n${url}\n\n이 주소는 이레 동안, 한 번만 쓸 수 있습니다. 그다음부터는 ${site(url)} 을 열면 됩니다.\n`
    : `${state.me.name} 님이 모아에서 함께 이야기하고 파일을 나누자고 합니다.\n\n아래 주소를 누르고 이름만 적으면 바로 들어올 수 있습니다. 맥에 모아가 깔려 있으면 열린 화면에서 '모아 앱으로 들어가기'를 누르세요.\n\n${url}\n\n이 주소는 이레 동안, 한 번만 쓸 수 있습니다. 그다음부터는 ${site(url)} 을 열면 됩니다.\n`);
  return true;
}
const mailed = n => notice(n > 1 ? `메일 ${n}통을 써 두었습니다. 메일 창에서 보내기를 눌러 주세요.` : '메일을 써 두었습니다. 메일 창에서 보내기를 눌러 주세요.');
async function invite(p) {
  if (p) return await handOver(p);
  const box = el('textarea', { rows: 2, required: true, placeholder: 'hong@example.com', autocomplete: 'off', spellcheck: false, ariaLabel: '부를 사람의 이메일' });
  let link = false;
  await sheet({
    title: '초대하기', ok: '메일로 보내기', wide: true,
    body: [el('label', { className: 'field' }, '부를 사람의 이메일', box, el('small', {}, '여러 명이면 띄어 쓰거나 줄을 바꿔 적으세요.')),
      el('p', {}, '받은 사람은 메일의 주소를 누르고 이름만 적으면 됩니다. 들어온 사람은 모두가 있는 방의 지난 대화와 함께 쓰는 파일 전체를 봅니다.'),
      el('div', {}, el('button', { type: 'button', className: 'text', onclick: event => { link = true; event.target.closest('dialog').close(); } }, '메일 말고 주소나 그림으로 부르기'))],
    work: async () => {
      const all = [...new Set(box.value.split(/[\s,;]+/).filter(Boolean))];
      if (all.length > 20) throw new Error('한 번에 스무 명까지 부를 수 있습니다.');
      const wrong = all.find(one => !/^[^@]+@[^@]+\.[^@.]+$/.test(one));
      if (!all.length || wrong) throw new Error(wrong ? `이메일을 다시 확인해 주세요: ${wrong}` : '이메일을 적어 주세요.');
      if (!await ready()) throw new Error('클라우드에 이어지지 않아 초대를 만들지 못했습니다.');
      let sent = 0;
      for (const one of all) if (await sendMail(one)) sent++;
      await refresh();
      if (sent) mailed(sent);
    },
  });
  if (link) await handOver();
}
/** 주소와 그림으로 건네기. */
async function handOver(p) {
  if (!await ready()) return;
  const { url } = await api('POST', `/api/invites${p ? `?member=${p.id}` : ''}`);
  refresh();
  const box = el('input', { value: url, readOnly: true, ariaLabel: '초대 주소' }), me = p?.id === state.me.id;
  const said = me ? '내 모아에 들어가는 주소입니다.' : `모아로 초대합니다. 이 주소를 누르고 ${p ? '들어오세요' : '이름을 적으면 들어올 수 있습니다'}.`;
  const share = mac ? () => native('share', { text: `${said}\n${url}` }) : navigator.share && (() => navigator.share({ text: said, url }).catch(() => { }));
  await sheet({
    title: me ? '내 아이폰에서 쓰기' : p ? `${p.name} 님이 다시 들어올 주소` : '이 주소를 보내세요', ok: '주소 복사', no: '닫기', wide: true, stay: true,
    body: el('div', { className: 'invite' }, qr(url), el('div', {},
      el('p', {}, me ? '아이폰 사진기로 이 그림을 비추면 내 모아가 열립니다. 다른 맥에서는 아래 주소를 여세요. 남에게 보내면 그 사람이 내 행세를 할 수 있습니다.'
        : p ? `이 주소를 열면 ${p.name} 님으로 들어옵니다. ${p.name} 님에게만 보내 주세요.`
          : '받은 사람은 주소를 누르고 이름과 이메일만 적으면 됩니다. 옆에 있으면 아이폰 사진기로 그림을 비춰도 됩니다.'), box,
      el('p', {}, me ? '하루 동안, 한 번만 쓸 수 있습니다.' : '하루 동안, 한 사람만 쓸 수 있습니다. 들어온 사람은 모두가 있는 방의 지난 대화와 함께 쓰는 파일 전체를 봅니다.'),
      el('div', { className: 'acts' }, p?.email && el('button', { type: 'button', onclick: safely(async event => { event.target.closest('dialog').close(); await sendMail(p.email, p); mailed(1); }) }, icon('mail'), '메일로 보내기'),
        share && el('button', { type: 'button', onclick: share }, icon('send'), '다른 것으로 보내기')))),
    work: async () => { await navigator.clipboard.writeText(url); notice('주소를 복사했습니다. 보낼 곳에 붙여 넣어 주세요.'); },
  });
}

/** 밖에서 쓰는 사람이 있거나 부른 사람이 있을 때만 맥을 깨워 둠. */
const stayAwake = () => native('awake', { on: localStorage.awake !== '0' && state.me.owner && state.cloud !== 'off' && (state.road.used || state.invites.length) ? '1' : '' });

// ── 이메일로 들어오려는 사람 ──
const knocked = new Set(), rang = new Set();
/** 주인에게 물음. 한 사람씩 가운데에 띄우고, 창이 뒤에 있으면 맥 알림도 보냄. 다른 것을 묻는 중이면 그 창이 닫힌 다음에 띄움. */
function drawKnocks() {
  const waiting = state.knocks ?? [];
  $('rail-knock').hidden = !waiting.length;
  $('rail-knock').textContent = waiting.length || '';
  for (const k of waiting.filter(k => !rang.has(k.key))) {
    rang.add(k.key);
    if (document.hidden || !document.hasFocus()) native('notify', { title: `${k.name} 님이 들어오려고 합니다`, body: '모아를 열어 들일지 골라 주세요.', room: '' });
  }
  const next = waiting.find(k => !knocked.has(k.key));
  if (!next || document.querySelector('dialog[open]')) return;
  knocked.add(next.key);
  letIn(next);
}
document.addEventListener('close', () => { if (state?.knocks?.length) drawKnocks(); }, true); // 어느 창이든 닫히면
const answerKnock = async (k, yes) => { await api('POST', `/api/knocks/${k.key}`, { yes }); await refresh(); };
const letIn = async k => {
  let look;
  await sheet({
    title: `${k.name} 님을 들일까요?`, ok: '들이기', no: '나중에',
    body: [el('p', {}, `${k.email} 이메일로 다른 기기에서 들어오려고 합니다. 그 사람 화면의 번호가 이것과 같을 때만 들이세요.`), el('p', { className: 'number' }, k.number)],
    work: async () => { await answerKnock(k, true); notice(`${k.name} 님을 들였습니다.`); },
    open: box => watching.add(look = () => { if (!state.knocks?.some(one => one.key === k.key)) box.close(); }), // 다른 기기에서 이미 골랐으면 닫음
  });
  watching.delete(look);
};
function setRelay() {
  const url = el('input', { value: state.road.own ? state.road.url : '', placeholder: 'https://moa.example.com', required: true, autocomplete: 'off', spellcheck: false });
  const key = el('input', { type: 'password', required: true, autocomplete: 'off', placeholder: '24자 이상' });
  return sheet({
    title: '내 서버로 잇기', ok: '잇기', wide: true,
    body: [el('p', {}, '늘 켜져 있는 내 서버에 모아를 올려 두었다면 클라우드 대신 그것을 거쳐 이을 수 있습니다. 하는 방법은 모아 소스 폴더의 설명 파일에 있습니다. 서버가 없으면 그냥 클라우드를 쓰세요.'),
      el('label', { className: 'field' }, '내 서버 주소', url), el('label', { className: 'field' }, '열쇠', key, el('small', {}, '서버에서 모아를 켤 때 정한 열쇠와 같아야 합니다.'))],
    work: async () => { await api('PUT', '/api/relay', { url: url.value.trim(), key: key.value.trim() }); await refresh(); },
  });
}
const cutRelay = () => sheet({
  title: '내 서버를 끊을까요?', ok: '끊기', danger: true, body: el('p', {}, '내 서버로 들어온 사람이 모두 끊기고, 다시 클라우드에 이어집니다. 주소가 달라지므로 새 주소를 보내 주어야 합니다.'),
  work: async () => { await api('PUT', '/api/relay', { url: '', key: '' }); await refresh(); },
});
const expel = p => sheet({
  title: `${p.name} 님을 내보낼까요?`, ok: '내보내기', danger: true, body: el('p', {}, '바로 끊기고 다시 들어올 수 없습니다. 지금까지 쓴 글과 올린 파일은 남습니다.'),
  work: async () => { await api('DELETE', `/api/people/${p.id}`); await refresh(); },
});
