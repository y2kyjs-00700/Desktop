'use strict';
// 소식: 대화에 밀려나지 않는 글과 공지, 댓글
let newsAt, newsOne, newsList, newsDue = 0; // 연 글의 번호, 그 글, 목록, 마지막으로 물은 차례
const newsRows = keeper(), newsParts = keeper();
const newsFile = f => `/api/board/files/${f.id}?x=1`;
const canBoard = () => !!state?.board;

// ── 쓰던 글. 올리다 실패하거나 화면을 닫아도 남도록 이 기기에 적어 둠 ──
const newsSlot = n => `news:${n ?? 'new'}`;
const newsKept = slot => { try { return JSON.parse(localStorage[slot] ?? 'null'); } catch { return null; } };
const dropNews = () => { for (const slot of Object.keys(localStorage).filter(k => /^(news|say):/.test(k))) localStorage.removeItem(slot); };

// ── 목록 ──
/** 이미 펼쳐 본 데까지 새로 받음. */
async function loadNews() {
  if (!canBoard()) return;
  const mine = ++newsDue, oldest = newsList?.posts.at(-1)?.n;
  const got = await api('GET', '/api/board');
  while (got.more && oldest && got.posts.at(-1).n > oldest) {
    const next = await api('GET', `/api/board?before=${got.posts.at(-1).n}`);
    got.posts.push(...next.posts);
    got.more = next.more;
  }
  if (mine !== newsDue) return;
  newsList = got;
  newsFresh(got.fresh);
  drawNews();
}
async function olderNews() {
  const mine = newsDue, next = await api('GET', `/api/board?before=${newsList.posts.at(-1).n}`);
  if (mine !== newsDue) return;
  newsList.posts.push(...next.posts);
  newsList.more = next.more;
  drawNews();
}
function drawNews() {
  if (!newsList) return;
  const { pinned, posts, more } = newsList, listing = document.body.classList.contains('listing');
  const row = p => newsRows.keep(p.n, JSON.stringify([p, p.n === newsAt && !listing, brief(p.at)]), () => newsRow(p, p.n === newsAt && !listing));
  const kept = newsKept(newsSlot());
  sync($('news-list'), [
    ...(kept ? [newsRows.keep('kept', kept.title, () => el('button', { className: 'room', onclick: safely(() => writeNews()) }, el('span', { className: 'news-mark' }, icon('edit')),
      el('span', { className: 'about' }, el('span', { className: 'line' }, el('strong', {}, kept.title || '제목 없음')), el('span', { className: 'line' }, el('span', { className: 'said' }, el('span', { className: 'draft' }, '쓰던 글'), '이어서 쓰기')))))] : []),
    ...(pinned.length ? [newsRows.keep('pins', '', () => el('h3', {}, '공지')), ...pinned.map(row)] : []),
    ...(pinned.length && posts.length ? [newsRows.keep('rest', '', () => el('h3', {}, '소식'))] : []),
    ...posts.map(row),
    ...(more ? [newsRows.keep('more', posts.at(-1).n, () => el('button', { className: 'news-more', onclick: safely(olderNews) }, '지난 소식 더 보기'))] : []),
    ...(!pinned.length && !posts.length && !kept ? [newsRows.keep('none', '', () => el('p', { className: 'none' }, '아직 소식이 없습니다. 위의 단추로 첫 글을 써 보세요.'))] : []),
  ]);
}
function newsRow(p, on) {
  return el('button', { className: `room news-row${p.fresh ? ' fresh' : ''}`, ariaCurrent: on ? 'true' : null, onclick: safely(() => openNews(p.n)) },
    p.pinned ? el('span', { className: 'news-mark pin' }, icon('pin')) : face(person(p.from) ?? { id: p.from, name: p.name }),
    el('span', { className: 'about' },
      el('span', { className: 'line' }, p.fresh && el('i', { className: 'news-dot', role: 'img', ariaLabel: '안 읽은 글' }), el('strong', {}, p.title), el('time', {}, brief(p.at))),
      el('span', { className: 'line' }, el('span', { className: 'said' }, `${p.name}${p.text ? `: ${p.text}` : ''}`),
        p.dues && icon('coin'), p.meet && el('small', { className: 'news-when' }, icon('calendar'), meetDay(p.meet, true)), p.poll && icon('poll'), p.files > 0 && !p.picture && icon('clip'), p.comments > 0 && el('small', { className: 'news-count', ariaLabel: `댓글 ${p.comments}개` }, icon('chat'), p.comments))),
    p.picture && el('img', { className: 'news-thumb', src: `/api/board/files/${p.picture}?show=true`, alt: '', loading: 'lazy' }));
}

// ── 글 하나 ──
let newsTurn = 0;
async function openNews(n, stay) {
  const mine = stay ? newsTurn : ++newsTurn; // stay는 보던 글을 새로 받는 것이라, 그사이 누른 글에 자리를 내줌
  const post = await api('GET', `/api/board/${n}`);
  if (mine !== newsTurn) return;
  const moved = newsAt !== n;
  [newsAt, newsOne] = [n, post];
  readNews(n);
  if (!stay) document.body.classList.remove('listing');
  if (moved) {
    newsParts.had.clear();
    $('news-word').value = localStorage[`say:${n}`] ?? '';
  }
  drawPost();
  if (moved) growSay(); // 칸이 보인 다음이라야 높이를 잴 수 있음
  drawNews();
  if (moved) $('news-body').scrollTop = 0;
}
function closeNews() {
  newsTurn++;
  newsAt = newsOne = undefined;
  if (innerWidth < 761) document.body.classList.add('listing');
  drawPost();
  drawNews();
}
function drawPost() {
  const p = newsOne;
  $('news-say').hidden = $('news-more').hidden = !p;
  if (!p) return $('news-body').replaceChildren(el('div', { className: 'nothing' }, icon('news'), el('strong', {}, '소식'), el('p', {}, '공지와 모임, 오래 두고 볼 글을 여기에 씁니다.'), el('button', { className: 'main', onclick: safely(() => writeNews()) }, icon('edit'), '글쓰기')));
  const part = (key, mark, make) => newsParts.keep(key, JSON.stringify(mark), make);
  const shots = p.files.filter(f => ['image', 'video'].includes(kindOf(f.name).id) && shows(f.name)), rest = p.files.filter(f => !shots.includes(f));
  let box = $('news-body').querySelector('article');
  if (!box) $('news-body').replaceChildren(box = el('article'));
  sync(box, [
    part('head', [p.title, p.name, p.pinned, p.edited, when(p.at)], () => el('header', {}, p.pinned && el('span', { className: 'news-tag' }, icon('pin'), '공지'), el('h2', {}, p.title),
      el('div', { className: 'news-by' }, face(person(p.from) ?? { id: p.from, name: p.name }, 'small'), el('strong', {}, p.name), el('small', {}, when(p.at) + (p.edited ? ', 고침' : ''))))),
    ...(p.text ? [part('text', p.text, () => el('p', { className: 'words' }, linked(p.text)))] : []),
    ...(shots.length ? [part('shots', shots, () => el('div', { className: `news-shots${shots.length === 1 ? ' one' : ''}` }, shots.map((f, i) => el('button', { ariaLabel: `${f.name} 크게 보기`, onclick: () => look(shots.map(newsLook), i) },
      kindOf(f.name).id === 'image' ? el('img', { src: `/api/board/files/${f.id}?show=true`, alt: f.name, loading: 'lazy' }) : [el('video', { src: `/api/board/files/${f.id}?show=true#t=0.1`, preload: 'metadata', muted: true, playsInline: true }), el('span', { className: 'news-play' }, icon('play'))]))))] : []),
    ...(p.dues ? [part('dues', [p.dues, state.me.id], () => duesBox(p))] : []),
    ...(p.meet ? [part('meet', [p.meet, state.me.id], () => meetBox(p))] : []),
    ...(p.poll ? [part('poll', [p.poll, state.me.id], () => pollBox(p))] : []),
    ...(rest.length ? [part('files', rest, () => el('ul', { className: 'rows news-files' }, rest.map((f, i) => el('li', {}, sheetIcon(f.name), el('button', { className: 'open grow', onclick: () => look(rest.map(newsLook), i) }, el('strong', {}, f.name), el('small', {}, size(f.size))),
      el('button', { className: 'icon', title: `${f.name} 받기`, onclick: () => get(newsFile(f)) }, icon('download'))))))] : []),
    part('said', p.comments.length, () => el('h3', {}, p.comments.length ? `댓글 ${p.comments.length}` : '아직 댓글이 없습니다')),
    ...p.comments.map(c => part(`c${c.n}`, [c, when(c.at)], () => commentRow(p, c))),
  ]);
}
const won = n => `${n.toLocaleString('ko-KR')}원`;
/** 회비 칸. 쓴 사람과 주인은 이름을 눌러 냄/안 냄을 적고, 다른 사람은 보기만 함. */
function duesBox(p) {
  const { amount, paid, unpaid, mine } = p.dues, can = p.from === state.me.id || state.me.owner, all = paid.length + unpaid.length;
  const mark = (who, yes) => safely(async () => { await api('PUT', `/api/board/${p.n}/paid`, { member: who.id, paid: yes }); await openNews(p.n, true); });
  const chip = (who, yes) => can
    ? el('button', { className: `payer${yes ? ' on' : ''}`, ariaPressed: String(yes), title: yes ? '안 낸 것으로 바꾸기' : '낸 것으로 적기', onclick: mark(who, !yes) }, yes && icon('check'), who.name)
    : el('span', { className: `payer${yes ? ' on' : ''}` }, yes && icon('check'), who.name);
  return el('section', { className: 'news-dues' },
    el('div', { className: 'line' }, icon('coin'), el('strong', {}, `회비 ${won(amount)}`), el('small', {}, `${paid.length}/${all}명 냄 · ${won(amount * paid.length)}`)),
    el('p', { className: 'mine' }, mine ? '나는 냈습니다.' : '나는 아직 안 냈습니다.'),
    el('div', { className: 'payers' }, ...paid.map(w => chip(w, true)), ...unpaid.map(w => chip(w, false))),
    can && el('small', { className: 'hint' }, '이름을 누르면 낸 것과 안 낸 것이 바뀝니다.'));
}
/** 모임 때. short면 목록에 붙일 만큼 짧게. */
function meetDay(at, short) {
  const d = new Date(at);
  return d.toLocaleString('ko-KR', short ? { month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' } : { year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric', weekday: 'long', hour: 'numeric', minute: '2-digit' });
}
/** datetime-local 칸이 읽는 꼴(이 기기의 시각). */
const localInput = at => { const d = new Date(at); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
/** 모임 칸. 가요/못 가요를 누르면 바로 들어가고, 같은 것을 다시 누르면 거둠. */
function meetBox(p) {
  const { at, place, going, away, mine } = p.meet, over = new Date(at) < new Date();
  const say = yes => safely(async () => {
    await api('PUT', `/api/board/${p.n}/go`, { going: mine === yes ? null : yes });
    await openNews(p.n, true);
  });
  return el('section', { className: `news-meet${over ? ' over' : ''}` },
    el('div', { className: 'line' }, icon('calendar'), el('strong', {}, meetDay(at)), over && el('small', {}, '지난 모임')),
    place && el('p', { className: 'place' }, place),
    el('div', { className: 'answers' },
      el('button', { className: `go${mine === true ? ' on' : ''}`, ariaPressed: String(mine === true), onclick: say(true) }, mine === true && icon('check'), '가요', el('b', {}, going.length)),
      el('button', { className: `go${mine === false ? ' on' : ''}`, ariaPressed: String(mine === false), onclick: say(false) }, mine === false && icon('check'), '못 가요', el('b', {}, away.length))),
    going.length > 0 && el('small', { className: 'who' }, `가요: ${going.join(', ')}`),
    away.length > 0 && el('small', { className: 'who' }, `못 가요: ${away.join(', ')}`));
}
/** 투표 칸. 누르면 바로 표가 들어가고, 다시 누르면 거둠. 하나만 고르는 투표는 다른 것을 누르면 옮겨 감. */
function pollBox(p) {
  const { options, multi, closed, people, mine } = p.poll, most = Math.max(1, ...options.map(o => o.voters.length));
  const can = p.from === state.me.id || state.me.owner;
  const pick = i => safely(async () => {
    const chosen = mine.includes(i) ? mine.filter(x => x !== i) : multi ? [...mine, i] : [i];
    await api('PUT', `/api/board/${p.n}/vote`, { choices: chosen });
    await openNews(p.n, true);
  });
  return el('section', { className: `news-poll${closed ? ' closed' : ''}` },
    el('div', { className: 'line' }, icon('poll'), el('strong', {}, '투표'), el('small', {}, [multi ? '여러 개 고르기' : '하나 고르기', `${people}명 참여`, closed && '끝남'].filter(Boolean).join(' · '))),
    el('ol', {}, options.map((o, i) => el('li', {},
      el('button', { className: `pick${mine.includes(i) ? ' on' : ''}`, disabled: closed, role: multi ? 'checkbox' : 'radio', ariaChecked: String(mine.includes(i)), onclick: pick(i) },
        el('span', { className: 'bar', style: `width: ${o.voters.length / most * 100}%` }),
        el('span', { className: 'mark' }, mine.includes(i) && icon('check')), el('span', { className: 'grow' }, o.text), el('b', {}, o.voters.length)),
      o.voters.length > 0 && el('small', { className: 'who' }, o.voters.join(', '))))),
    can && el('button', { className: 'text', onclick: safely(() => api('PUT', `/api/board/${p.n}/poll`, { yes: !closed }).then(() => openNews(p.n, true))) }, closed ? '투표 다시 열기' : '투표 끝내기'));
}
const newsLook = f => ({ name: f.name, url: newsFile(f), note: size(f.size), actions: [['download', '받기', () => get(newsFile(f))]] });
function commentRow(p, c) {
  const my = c.from === state.me.id, more = [
    ['copy', '복사', () => navigator.clipboard.writeText(c.text)],
    my && ['edit', '고치기', () => { const box = el('textarea', { rows: 4, maxLength: 2000, value: c.text }); return sheet({ title: '댓글 고치기', ok: '고치기', body: box, work: () => api('PATCH', `/api/board/${p.n}/comments/${c.n}`, { text: box.value }) }); }],
    (my || state.me.owner) && ['trash', '지우기', () => sheet({ title: '댓글을 지울까요?', ok: '지우기', danger: true, body: el('p', {}, c.text.slice(0, 120)), work: () => api('DELETE', `/api/board/${p.n}/comments/${c.n}`) }), true],
  ].filter(Boolean);
  return el('div', { className: 'news-comment', oncontextmenu: event => { event.preventDefault(); menu(event, more); } }, face(person(c.from) ?? { id: c.from, name: c.name }, 'small'),
    el('div', { className: 'grow' }, el('div', { className: 'line' }, el('b', {}, c.name), el('small', {}, when(c.at) + (c.edited ? ', 고침' : ''))), el('p', { className: 'words' }, linked(c.text))),
    el('button', { className: 'icon', title: '댓글 더 보기', onclick: event => menu(event.currentTarget, more) }, icon('more')));
}
function newsMenu(at) {
  const p = newsOne, my = p.from === state.me.id;
  menu(at, [
    state.board.lead && ['pin', p.pinned ? '공지에서 내리기' : '공지로 맨 위에 두기', () => api('PUT', `/api/board/${p.n}/pin`, { yes: !p.pinned })],
    my && ['edit', '고치기', () => writeNews(p)],
    p.text && ['copy', '글 복사', () => navigator.clipboard.writeText(`${p.title}\n\n${p.text}`)],
    (my || state.me.owner) && ['trash', '지우기', () => sheet({ title: '이 글을 지울까요?', ok: '지우기', danger: true, body: el('p', {}, `${p.title}. 댓글과 붙인 파일도 함께 지워지고 되돌릴 수 없습니다.`), work: () => api('DELETE', `/api/board/${p.n}`) }), true],
  ].filter(Boolean));
}

// ── 댓글 쓰기 ──
function growSay() {
  const box = $('news-word');
  box.style.height = 'auto';
  box.style.height = `${Math.min(box.scrollHeight, 168)}px`;
  $('news-send').disabled = !box.value.trim();
}
$('news-word').addEventListener('input', () => { growSay(); if ($('news-word').value) localStorage[`say:${newsAt}`] = $('news-word').value; else localStorage.removeItem(`say:${newsAt}`); });
$('news-word').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); $('news-say').requestSubmit(); } });
$('news-say').onsubmit = event => {
  event.preventDefault();
  const n = newsAt, text = $('news-word').value.trim();
  if (!text || $('news-send').disabled) return;
  $('news-send').disabled = true;
  safely(async () => {
    try { await api('POST', `/api/board/${n}/comments`, { text }); } finally { growSay(); }
    if (localStorage[`say:${n}`]?.trim() === text) localStorage.removeItem(`say:${n}`);
    if (newsAt !== n) return;
    if ($('news-word').value.trim() === text) $('news-word').value = '';
    growSay();
    await openNews(n, true);
    $('news-body').scrollTop = $('news-body').scrollHeight;
  })();
};

// ── 글쓰기 ──
/** post를 주면 그 글을 고침. 파일은 붙이는 대로 올려 두고, 글은 적는 대로 이 기기에 남김. */
async function writeNews(post) {
  const slot = newsSlot(post?.n), kept = newsKept(slot);
  const draft = kept ?? { title: post?.title ?? '', text: post?.text ?? '', files: post?.files ?? [], pinned: false, key: newPass(), poll: null };
  const title = el('input', { value: draft.title, maxLength: 100, autocomplete: 'off', placeholder: '제목', ariaLabel: '제목' }), text = el('textarea', { value: draft.text, maxLength: 10000, rows: 9, placeholder: '내용', ariaLabel: '내용' });
  const pin = el('input', { type: 'checkbox', checked: draft.pinned }), chips = el('ul', { className: 'rows news-files' }), input = el('input', { type: 'file', multiple: true, hidden: true });
  let items = draft.files.map(f => ({ ...f, state: 'done' })), over = false, box;
  // 투표는 새 글에만 붙임. 올린 뒤에는 고를 것을 바꾸지 않음
  const poll = el('div', { className: 'news-poll-edit', hidden: !draft.poll }), multi = el('input', { type: 'checkbox', checked: !!draft.poll?.multi });
  const choice = (value = '') => { const one = el('input', { value, maxLength: 80, autocomplete: 'off', placeholder: '고를 것', ariaLabel: '고를 것' }); one.addEventListener('input', () => keep()); return one; };
  const choices = el('div', { className: 'choices' }, ...(draft.poll?.options ?? ['', '']).map(choice));
  const more = el('button', { type: 'button', className: 'text', onclick: () => { if (choices.children.length >= 10) return notice('고를 것은 10개까지 둘 수 있습니다.', null, null, true); choices.append(choice()); choices.lastChild.focus(); keep(); } }, icon('plus'), '고를 것 더하기');
  multi.addEventListener('input', () => keep());
  poll.append(el('div', { className: 'line' }, icon('poll'), el('strong', { className: 'grow' }, '투표'), el('button', { type: 'button', className: 'icon', title: '투표 빼기', onclick: () => { poll.hidden = true; keep(); } }, icon('close'))),
    choices, el('div', { className: 'news-tools' }, more, el('label', {}, multi, '여러 개 고를 수 있음')));
  const pollOn = () => !poll.hidden;
  // 모임은 새 글에 붙이고, 모임이 있는 글을 고칠 때는 때와 곳만 바꿈
  const had = draft.meet ?? (post?.meet && { at: localInput(post.meet.at), place: post.meet.place ?? '' });
  const meet = el('div', { className: 'news-meet-edit', hidden: !had });
  const meetAt = el('input', { type: 'datetime-local', value: had?.at ?? '', ariaLabel: '모임 날짜와 시각' }), place = el('input', { value: had?.place ?? '', maxLength: 100, autocomplete: 'off', placeholder: '장소 (안 적어도 됨)', ariaLabel: '장소' });
  for (const one of [meetAt, place]) one.addEventListener('input', () => keep());
  meet.append(el('div', { className: 'line' }, icon('calendar'), el('strong', { className: 'grow' }, '모임'), !post?.meet && el('button', { type: 'button', className: 'icon', title: '모임 빼기', onclick: () => { meet.hidden = true; keep(); } }, icon('close'))), meetAt, place);
  const meetOn = () => !meet.hidden;
  const dues = el('div', { className: 'news-dues-edit', hidden: !draft.dues });
  const amount = el('input', { type: 'number', min: 1, max: 100000000, step: 1, inputMode: 'numeric', value: draft.dues?.amount ?? '', placeholder: '한 사람 금액(원)', ariaLabel: '회비 금액' });
  amount.addEventListener('input', () => keep());
  dues.append(el('div', { className: 'line' }, icon('coin'), el('strong', { className: 'grow' }, '회비'), el('button', { type: 'button', className: 'icon', title: '회비 빼기', onclick: () => { dues.hidden = true; keep(); } }, icon('close'))), amount);
  const duesOn = () => !post && !dues.hidden;
  const keep = () => {
    if (over) return;
    Object.assign(draft, { title: title.value, text: text.value, pinned: pin.checked, files: items.filter(f => f.id).map(({ id, name, size }) => ({ id, name, size })),
      poll: !post && pollOn() ? { options: [...choices.children].map(c => c.value), multi: multi.checked } : null,
      meet: meetOn() ? { at: meetAt.value, place: place.value } : null, dues: duesOn() ? { amount: amount.value } : null });
    const same = post && draft.title === post.title && draft.text === post.text && JSON.stringify(draft.files.map(f => f.id)) === JSON.stringify(post.files.map(f => f.id))
      && (!post.meet || draft.meet?.at === localInput(post.meet.at) && draft.meet?.place === (post.meet.place ?? ''));
    if (same || !post && !draft.title.trim() && !draft.text.trim() && !draft.files.length && !draft.poll && !draft.meet && !draft.dues) localStorage.removeItem(slot); else localStorage[slot] = JSON.stringify(draft);
  };
  const drawChips = () => chips.replaceChildren(...items.map(f => el('li', {}, sheetIcon(f.name), el('span', { className: 'grow' }, el('strong', {}, f.name), f.state === 'go' ? el('progress', { max: 1, value: f.part }) : el('small', { className: f.state === 'bad' ? 'why' : '' }, f.state === 'bad' ? f.why : size(f.size))),
    f.state === 'bad' && f.file && el('button', { type: 'button', onclick: () => send(f) }, '다시'),
    el('button', { type: 'button', className: 'icon', title: `${f.name} 빼기`, onclick: () => { f.stop?.(); items = items.filter(one => one !== f); drawChips(); keep(); } }, icon('close')))));
  const send = f => {
    Object.assign(f, { state: 'go', part: 0, id: undefined });
    const { done, stop } = put(`/api/board/files?name=${q(f.name)}`, f.file, part => { f.part = part; const bar = chips.children[items.indexOf(f)]?.querySelector('progress'); if (bar) bar.value = part; });
    f.stop = stop;
    f.done = done.then(({ id }) => { Object.assign(f, { id, state: 'done' }); }, error => { Object.assign(f, { state: 'bad', why: error.message }); }).then(() => { f.stop = undefined; drawChips(); keep(); });
    drawChips();
  };
  const attach = files => {
    if (items.length + files.length > 50) return notice('파일은 50개까지 붙일 수 있습니다.', null, null, true);
    for (const file of files) { const f = { name: file.name, size: file.size, file }; items.push(f); send(f); }
  };
  input.onchange = () => { attach([...input.files]); input.value = ''; };
  title.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); if (!event.isComposing && event.keyCode !== 229) text.focus(); } });
  text.addEventListener('paste', event => { const files = [...event.clipboardData.files]; if (files.length) { event.preventDefault(); attach(files); } });
  for (const one of [title, text, pin]) one.addEventListener('input', keep);
  drawChips();
  const restart = kept && el('p', { className: 'news-kept' }, '쓰던 글을 이어서 씁니다. ', el('button', { type: 'button', className: 'text', onclick: () => { over = true; for (const f of items) f.stop?.(); localStorage.removeItem(slot); box.close(); safely(writeNews)(post); } }, post ? '올린 글로 되돌리기' : '지우고 새로 쓰기'));
  const done = await sheet({
    title: post ? '글 고치기' : '글쓰기', ok: post ? '고치기' : '올리기', wide: true,
    body: [restart, title, text, (!post || post.meet) && meet, !post && poll, !post && state.me.owner && dues, chips, el('div', { className: 'news-tools' }, el('button', { type: 'button', onclick: () => input.click() }, icon('clip'), '사진과 파일'), input,
      !post && state.me.owner && el('button', { type: 'button', onclick: () => { dues.hidden = false; keep(); amount.focus(); } }, icon('coin'), '회비'),
      !post && el('button', { type: 'button', onclick: () => { meet.hidden = false; keep(); meetAt.focus(); } }, icon('calendar'), '모임'),
      !post && el('button', { type: 'button', onclick: () => { poll.hidden = false; keep(); choices.querySelector('input:placeholder-shown')?.focus(); } }, icon('poll'), '투표'),
      !post && state.board.lead && el('label', {}, pin, '공지로 맨 위에 두기'))],
    open: node => { box = node; node.classList.add('news-write'); droppable(node.querySelector('form'), files => attach(files.map(f => f.file))); (title.value ? text : title).focus(); },
    work: async () => {
      if (!title.value.trim()) { title.focus(); throw new Error('제목을 적어 주세요.'); }
      for (let going; (going = items.filter(f => f.state === 'go')).length;) await Promise.all(going.map(f => f.done));
      if (items.some(f => f.state === 'bad')) throw new Error('올리지 못한 파일이 있습니다. 다시 올리거나 빼 주세요.');
      keep();
      const picks = pollOn() ? [...choices.children].map(c => c.value.trim()).filter(Boolean) : null;
      if (!post && picks && picks.length < 2) { (choices.querySelector('input:placeholder-shown') ?? choices.lastChild).focus(); throw new Error('투표에는 고를 것이 둘 이상 있어야 합니다.'); }
      if (meetOn() && !meetAt.value) { meetAt.focus(); throw new Error('모임 날짜와 시각을 골라 주세요.'); }
      if (duesOn() && !(+amount.value >= 1)) { amount.focus(); throw new Error('회비 금액을 적어 주세요.'); }
      const body = { title: title.value, text: text.value, files: items.map(f => f.id), pinned: pin.checked, key: draft.key, ...(!post && picks && { poll: picks, multi: multi.checked }),
        ...(meetOn() && { meetAt: new Date(meetAt.value).toISOString(), place: place.value }), ...(duesOn() && { dues: Math.round(+amount.value) }) };
      try { var { n } = await api(post ? 'PATCH' : 'POST', post ? `/api/board/${post.n}` : '/api/board', body); } catch (error) {
        // 하루가 지났거나 모아를 다시 켜서 올려 둔 파일이 치워졌으면, 가지고 있는 것은 다시 올리고 없는 것은 골라 달라고 함
        if (error.status === 409) { const old = new Set(post?.files.map(f => f.id)); for (const f of items.filter(f => !old.has(f.id))) if (f.file) send(f); else Object.assign(f, { state: 'bad', id: undefined, why: '빼고 다시 붙여 주세요' }); drawChips(); }
        throw error;
      }
      over = true;
      localStorage.removeItem(slot);
      return n;
    },
  });
  if (!done) { for (const f of items) f.stop?.(); keep(); drawNews(); return; }
  await openNews(done);
  await loadNews();
}

// ── 안 읽은 글 ──
let newsUnread = 0;
/** 왼쪽 소식 단추에 안 읽은 글 수를 붙임. */
function newsFresh(count) {
  newsUnread = count ?? 0;
  $('rail-fresh').hidden = !newsUnread || !canBoard();
  $('rail-fresh').textContent = newsUnread > 99 ? '99+' : newsUnread;
}
/** 연 글은 서버가 읽은 것으로 적으므로, 화면도 다시 묻지 않고 바로 지움. */
function readNews(n) {
  for (const p of [...(newsList?.pinned ?? []), ...(newsList?.posts ?? [])]) if (p.n === n && p.fresh) { p.fresh = false; newsFresh(newsUnread - 1); }
}

// ── 다른 화면과 잇기 ──
/** 예전 모아에 들어가 있으면 소식이 없으므로 단추를 숨김. */
function lookNews() {
  $('rail-news').hidden = !canBoard();
  newsFresh(state?.board?.fresh);
  if (!canBoard() && tab === 'board') show('chat');
}
let newsTimer;
const newsBad = safely(error => { throw error; });
async function newsAgain() {
  await loadNews();
  const n = newsAt;
  if (n) try { await openNews(n, true); } catch (error) { if (error.status !== 404) throw error; if (newsAt === n) closeNews(); }
}
/** 누가 글을 쓰거나 고침. 잇달아 오면 한 번에 받음. */
function newsChanged() {
  clearTimeout(newsTimer);
  if (tab === 'board') newsTimer = setTimeout(() => newsAgain().catch(error => { if (error.status) newsBad(error); }), 80); // 끊긴 것이면 이어질 때 새로 받음
  else if (canBoard()) newsTimer = setTimeout(() => api('GET', '/api/board/fresh').then(got => newsFresh(got.fresh), () => { }), 300); // 다른 화면에서는 수만 셈
}
function enterNews() {
  if (!newsAt && innerWidth < 761) document.body.classList.add('listing');
  if (!newsAt) drawPost();
  safely(newsAgain)();
}
$('news-back').onclick = () => { document.body.classList.add('listing'); drawNews(); };
$('news-new').onclick = safely(() => writeNews());
$('news-more').onclick = event => newsMenu(event.currentTarget);
