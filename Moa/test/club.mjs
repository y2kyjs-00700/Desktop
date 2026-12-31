// 소식 시험: 글과 공지, 댓글, 붙인 파일. 세 사람이 함께 씀.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noChrome, openChrome } from './chrome.mjs';
import { Person, codeIn, data, f, here, startApp, stop, until } from './kit.mjs';

let app = await startApp(/함께 쓸 폴더/);
const owner = new Person(here), ann = new Person(here), bob = new Person(here);
await owner.ok('POST', '/api/join', { code: codeIn(app.output), name: '주인', email: 'owner@example.com' });
await until(async () => (await owner.ok('GET', '/api/state')).cloud === 'on', '클라우드');
for (const [who, name] of [[ann, '안나'], [bob, '보람']]) await who.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites', {})).url), name });
const write = async (who, title, more = {}) => (await who.ok('POST', '/api/board', { title, text: '', ...more })).n;
const read = (who, n) => who.ok('GET', `/api/board/${n}`), list = (who, before) => who.ok('GET', `/api/board${before ? `?before=${before}` : ''}`);
const upload = async (who, name, bytes = Buffer.from(name)) => (await who.ok('PUT', `/api/board/files?name=${f(name)}`, new Uint8Array(bytes))).id;
const onDisk = () => readdirSync(join(data, 'board/files')).length;

test('글을 쓰면 모두가 보고, 고치고 지우는 것은 쓴 사람만 함', async () => {
  await bob.live();
  const n = await write(ann, '첫 글', { text: '안녕하세요' });
  await until(() => bob.events.some(e => e.type === 'board' && e.n === n), '바로 알림');
  assert.deepEqual(await read(bob, n).then(p => [p.title, p.text, p.name, p.edited]), ['첫 글', '안녕하세요', '안나', false]);
  await bob.fails(403, 'PATCH', `/api/board/${n}`, { title: '남이', text: '' });
  await owner.fails(403, 'PATCH', `/api/board/${n}`, { title: '주인이', text: '' });
  await bob.fails(403, 'DELETE', `/api/board/${n}`);
  await ann.ok('PATCH', `/api/board/${n}`, { title: '고친 글', text: '반갑습니다' });
  assert.deepEqual(await read(bob, n).then(p => [p.title, p.edited]), ['고친 글', true]);
  await owner.ok('DELETE', `/api/board/${n}`);
  await ann.fails(404, 'GET', `/api/board/${n}`);
  assert.ok(await write(ann, '다음 글') > n, '지운 번호를 다시 쓰지 않음');
});

test('들어오지 않은 사람은 소식도 붙인 파일도 못 봄', async () => {
  const id = await upload(ann, '비밀.txt'), n = await write(ann, '우리끼리', { files: [id] }), stranger = new Person(here);
  for (const path of ['/api/board', `/api/board/${n}`, `/api/board/files/${id}`]) await stranger.fails(401, 'GET', path);
  await stranger.fails(401, 'POST', '/api/board', { title: '몰래' });
});

test('제목이 없거나 너무 길면 올리지 않음', async () => {
  await ann.fails(400, 'POST', '/api/board', { title: '  ', text: '내용' });
  await ann.fails(400, 'POST', '/api/board', { title: '가'.repeat(101) });
  await ann.fails(400, 'POST', '/api/board', { title: '긴 글', text: '가'.repeat(10001) });
  const n = await write(ann, '아주 긴 글', { text: '가'.repeat(10000) });
  assert.equal((await read(bob, n)).text.length, 10000);
});

test('공지는 주인만 정하고, 맨 위에 따로 나옴', async () => {
  await ann.fails(403, 'POST', '/api/board', { title: '내가 공지', pinned: true });
  const n = await write(owner, '회칙', { pinned: true }), other = await write(ann, '잡담');
  await ann.fails(403, 'PUT', `/api/board/${other}/pin`, { yes: true });
  const now = await list(bob);
  assert.deepEqual(now.pinned.map(p => p.n), [n]);
  assert.ok(!now.posts.some(p => p.n === n));
  await owner.ok('PUT', `/api/board/${n}/pin`, { yes: false });
  assert.ok((await list(bob)).posts.some(p => p.n === n), '내린 공지도 남음');
});

test('붙인 파일은 이름 그대로 받고, 남이 올려 둔 것은 못 붙이고, 빼거나 지우면 디스크에서도 없어짐', async () => {
  const before = onDisk(), [a, b] = [await upload(ann, '사진 가.png'), await upload(ann, '회의록.txt')];
  await bob.fails(409, 'POST', '/api/board', { title: '가로채기', files: [a] });
  await bob.fails(404, 'GET', `/api/board/files/${a}`); // 글에 붙기 전에는 아무도 못 봄
  const n = await write(ann, '파일 있는 글', { files: [a, b] });
  assert.deepEqual((await read(bob, n)).files.map(x => x.name), ['사진 가.png', '회의록.txt']);
  assert.equal((await list(bob)).posts.find(p => p.n === n).picture, a);
  const got = await bob.call('GET', `/api/board/files/${b}`);
  assert.match(got.headers.get('content-disposition'), /attachment/);
  assert.equal(await got.text(), '회의록.txt');
  await bob.fails(404, 'GET', '/api/board/files/..%2F1.json');
  await ann.ok('PATCH', `/api/board/${n}`, { title: '파일 하나', files: [b] });
  await bob.fails(404, 'GET', `/api/board/files/${a}`);
  await ann.ok('PATCH', `/api/board/${n}`, { title: '글만 고침' }); // files가 없으면 그대로 둠
  assert.equal((await read(bob, n)).files.length, 1);
  await ann.ok('DELETE', `/api/board/${n}`);
  assert.equal(onDisk(), before);
});

test('같은 글을 다시 올려도 하나만 남음', async () => {
  const key = 'a'.repeat(48), n = await write(ann, '한 번만', { key });
  assert.equal(await write(ann, '한 번만', { key }), n);
  assert.notEqual(await write(bob, '한 번만', { key }), n);
});

test('댓글은 쓴 사람이 고치고, 쓴 사람과 주인이 지움', async () => {
  const n = await write(ann, '댓글 받는 글');
  await bob.ok('POST', `/api/board/${n}/comments`, { text: '하나' });
  await ann.ok('POST', `/api/board/${n}/comments`, { text: '둘' });
  await ann.fails(400, 'POST', `/api/board/${n}/comments`, { text: ' ' });
  await ann.fails(403, 'PATCH', `/api/board/${n}/comments/1`, { text: '남의 것' });
  await owner.fails(403, 'PATCH', `/api/board/${n}/comments/1`, { text: '주인도 못 고침' });
  await ann.fails(403, 'DELETE', `/api/board/${n}/comments/1`);
  await bob.fails(400, 'PATCH', `/api/board/${n}/comments/1`, {});
  await bob.ok('PATCH', `/api/board/${n}/comments/1`, { text: '하나 고침' });
  assert.deepEqual((await read(ann, n)).comments.map(c => [c.n, c.name, c.text, c.edited]), [[1, '보람', '하나 고침', true], [2, '안나', '둘', false]]);
  await owner.ok('DELETE', `/api/board/${n}/comments/1`);
  assert.deepEqual((await read(ann, n)).comments.map(c => c.n), [2]);
  assert.equal((await list(ann)).posts.find(p => p.n === n).comments, 1);
});

test('여럿이 한꺼번에 댓글을 달아도 하나도 빠지지 않음', async () => {
  const n = await write(ann, '붐비는 글');
  await Promise.all([owner, ann, bob].flatMap(who => Array.from({ length: 10 }, (_, i) => who.ok('POST', `/api/board/${n}/comments`, { text: `${i}` }))));
  assert.deepEqual((await read(ann, n)).comments.map(c => c.n), Array.from({ length: 30 }, (_, i) => i + 1));
});

test('지난 소식은 조금씩 이어서 받음', async () => {
  for (let i = 0; i < 35; i++) await write(bob, `글 ${i}`);
  const first = await list(ann), second = await list(ann, first.posts.at(-1).n);
  assert.deepEqual([first.posts.length, first.more], [30, true]);
  assert.ok(second.posts.length > 0 && second.posts[0].n < first.posts.at(-1).n);
});

test('안 읽은 소식을 사람마다 세고, 열면 읽은 것이 되고, 껐다 켜도 남음', async () => {
  const fresh = async who => (await who.ok('GET', '/api/board/fresh')).fresh;
  const late = new Person(here); // 이제 들어온 사람은 지난 글이 모두 읽은 것
  await late.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites', {})).url), name: '늦게' });
  assert.equal(await fresh(late), 0);
  const [ownerBefore, bobBefore] = [await fresh(owner), await fresh(bob)];
  const n = await write(ann, '읽음 시험');
  assert.deepEqual([await fresh(owner), await fresh(bob), await fresh(late), await fresh(ann)], [ownerBefore + 1, bobBefore + 1, 1, await fresh(ann)]);
  assert.equal((await list(ann)).posts.find(p => p.n === n).fresh, false); // 내가 쓴 글은 새 글이 아님
  const row = (await list(late)).posts.find(p => p.n === n);
  assert.equal(row.fresh, true);
  assert.equal((await late.ok('GET', '/api/state')).board.fresh, 1);
  await read(late, n);
  assert.deepEqual([await fresh(late), (await list(late)).posts.find(p => p.n === n).fresh], [0, false]);
  assert.equal(await fresh(owner), ownerBefore + 1); // 남이 읽어도 내 것은 그대로
  const gone = await write(ann, '지울 글');
  assert.equal(await fresh(late), 1);
  await ann.ok('DELETE', `/api/board/${gone}`);
  assert.equal(await fresh(late), 0); // 지운 글은 세지 않음
  await write(ann, '켜도 남는지');
  await stop(app);
  app = await startApp(/함께 쓸 폴더/);
  assert.deepEqual([await fresh(late), (await list(late)).posts.find(p => p.n === n).fresh], [1, false]);
});

test('투표: 하나만 또는 여럿 고르고, 다시 누르면 거두고, 끝나면 못 고름', async () => {
  for (const bad of [[], ['하나'], ['같음', '같음'], Array.from({ length: 11 }, (_, i) => `${i}`), ['가', 'x'.repeat(81)]])
    await ann.fails(400, 'POST', '/api/board', { title: '잘못된 투표', poll: bad });
  const n = await write(ann, '토요일 몇 시?', { poll: [' 10시 ', '11시', '', '12시'] });
  assert.equal((await list(bob)).posts.find(p => p.n === n).poll, true);
  const poll = async who => (await read(who, n)).poll, vote = (who, choices) => who.ok('PUT', `/api/board/${n}/vote`, { choices });
  assert.deepEqual((await poll(bob)).options.map(o => o.text), ['10시', '11시', '12시']); // 빈 칸은 빼고 앞뒤 빈칸은 지움
  await vote(bob, [1]); await vote(owner, [1]); await vote(ann, [0]);
  await bob.fails(400, 'PUT', `/api/board/${n}/vote`, { choices: [0, 2] }); // 하나만
  await bob.fails(400, 'PUT', `/api/board/${n}/vote`, { choices: [3] }); // 없는 것
  let got = await poll(bob);
  assert.deepEqual([got.options.map(o => o.voters), got.people, got.mine, got.multi], [[['안나'], ['보람', '주인'], []], 3, [1], false]);
  await vote(bob, [2]); // 다른 것을 고르면 옮겨 감
  await vote(owner, []); // 비우면 거둠
  got = await poll(ann);
  assert.deepEqual([got.options.map(o => o.voters.length), got.people, got.mine], [[1, 0, 1], 2, [0]]);
  await bob.fails(403, 'PUT', `/api/board/${n}/poll`, { yes: true }); // 쓴 사람과 주인만 끝냄
  await ann.ok('PUT', `/api/board/${n}/poll`, { yes: true });
  await bob.fails(409, 'PUT', `/api/board/${n}/vote`, { choices: [0] });
  assert.equal((await poll(bob)).closed, true);
  await owner.ok('PUT', `/api/board/${n}/poll`, { yes: false });
  await vote(bob, [0]);
  await ann.ok('PATCH', `/api/board/${n}`, { title: '토요일 몇 시? (고침)', text: '' }); // 고쳐도 표는 남음
  assert.deepEqual((await poll(bob)).options.map(o => o.voters.length), [2, 0, 0]);

  const many = await write(bob, '먹을 것', { poll: ['고기', '회', '국수'], multi: true });
  await ann.ok('PUT', `/api/board/${many}/vote`, { choices: [2, 0, 0] });
  assert.deepEqual((await read(ann, many)).poll.mine, [0, 2]);
  await bob.fails(404, 'PUT', `/api/board/${await write(bob, '투표 없음')}/vote`, { choices: [0] });
});

test('모임: 때와 곳을 붙이고, 가요/못 가요를 고르고 거두고, 때를 고쳐도 대답은 남음', async () => {
  const soon = new Date(Date.now() + 3 * 864e5).toISOString(), later = new Date(Date.now() + 5 * 864e5).toISOString();
  for (const bad of [{ meetAt: new Date(Date.now() - 3 * 864e5).toISOString() }, { meetAt: new Date(Date.now() + 3 * 365 * 864e5).toISOString() }, { meetAt: soon, place: 'x'.repeat(101) }])
    await ann.fails(400, 'POST', '/api/board', { title: '잘못된 모임', ...bad });
  const n = await write(ann, '토요일 정모', { meetAt: soon, place: ' 시청역 3번 출구 ' });
  assert.equal(new Date((await list(bob)).posts.find(p => p.n === n).meet).getTime(), new Date(soon).getTime());
  const meet = async who => (await read(who, n)).meet, go = (who, going) => who.ok('PUT', `/api/board/${n}/go`, { going });
  assert.deepEqual(await meet(bob).then(m => [m.place, m.going, m.away, m.mine]), ['시청역 3번 출구', [], [], null]);
  await go(bob, true); await go(owner, false); await go(ann, true);
  assert.deepEqual(await meet(bob).then(m => [m.going, m.away, m.mine]), [['보람', '안나'], ['주인'], true]);
  await go(bob, false); await go(owner, null); // 바꾸고 거둠
  assert.deepEqual(await meet(ann).then(m => [m.going, m.away, m.mine]), [['안나'], ['보람'], true]);
  await ann.ok('PATCH', `/api/board/${n}`, { title: '토요일 정모 (바뀜)', text: '', meetAt: later, place: '강남역' });
  const moved = await meet(bob);
  assert.deepEqual([new Date(moved.at).getTime(), moved.place, moved.going, moved.away], [new Date(later).getTime(), '강남역', ['안나'], ['보람']]);
  await ann.ok('PATCH', `/api/board/${n}`, { title: '때는 그대로', text: '' }); // 때를 안 보내면 그대로
  assert.equal((await meet(bob)).place, '강남역');
  await bob.fails(404, 'PUT', `/api/board/${await write(bob, '모임 없음')}/go`, { going: true });
});

test('회비: 주인만 걷고, 쓴 사람과 주인이 낸 사람을 적고, 모두 볼 수 있음', async () => {
  await ann.fails(403, 'POST', '/api/board', { title: '회비 아님', dues: 10000 });
  for (const bad of [0, -5, 100_000_001]) await owner.fails(400, 'POST', '/api/board', { title: '잘못된 회비', dues: bad });
  const n = await write(owner, '1월 회비', { dues: 30000 });
  assert.equal((await list(bob)).posts.find(p => p.n === n).dues, 30000);
  const dues = async who => (await read(who, n)).dues, pay = (who, member, paid) => who.ok('PUT', `/api/board/${n}/paid`, { member, paid });
  const id = name => state.people.find(p => p.name === name).id, state = await owner.ok('GET', '/api/state');
  let got = await dues(bob);
  assert.deepEqual([got.amount, got.paid.length, got.unpaid.length, got.mine], [30000, 0, state.people.length, false]); // 처음에는 모두 안 냄
  await pay(owner, id('보람'), true); await pay(owner, id('안나'), true); await pay(owner, id('보람'), true); // 두 번 적어도 하나
  await bob.fails(403, 'PUT', `/api/board/${n}/paid`, { member: id('보람'), paid: false }); // 남이 적지 못함
  await owner.fails(404, 'PUT', `/api/board/${n}/paid`, { member: 'nobody', paid: true });
  got = await dues(bob);
  assert.deepEqual([got.paid.map(p => p.name), got.mine], [['보람', '안나'], true]);
  await pay(owner, id('안나'), false);
  got = await dues(ann);
  assert.deepEqual([got.paid.map(p => p.name), got.mine, got.unpaid.some(p => p.name === '안나')], [['보람'], false, true]);
  await owner.fails(404, 'PUT', `/api/board/${await write(owner, '회비 없음')}/paid`, { member: id('보람'), paid: true });
});

test('껐다 켜도 남고, 깨진 글 하나가 나머지를 막지 않음', async () => {
  const id = await upload(ann, '남는 파일.txt'), n = await write(ann, '남는 글', { files: [id] }), loose = await upload(ann, '붙이지 않은 것.txt');
  await ann.ok('POST', `/api/board/${n}/comments`, { text: '남는 댓글' });
  const before = onDisk();
  await stop(app);
  app = await startApp(/함께 쓸 폴더/);
  assert.deepEqual(await read(bob, n).then(p => [p.title, p.files[0].name, p.comments[0].text]), ['남는 글', '남는 파일.txt', '남는 댓글']);
  assert.equal(onDisk(), before - 1, '붙이지 않은 파일은 치움');
  await ann.fails(409, 'POST', '/api/board', { title: '없어진 파일', files: [loose] });
  await stop(app);
  writeFileSync(join(data, 'board/99999.json'), '{"n":99999,"tit');
  app = await startApp(/함께 쓸 폴더/);
  assert.equal((await read(bob, n)).title, '남는 글');
  await bob.fails(404, 'GET', '/api/board/99999');
  assert.equal(await write(bob, '그다음'), 100000);
});

// ── 화면 ──
const chrome = noChrome ? null : await openChrome();
after(() => chrome?.close());
const skip = noChrome;

test('화면에서 글을 쓰고, 다른 사람 화면에 바로 나타나고, 댓글을 닮', { skip }, async () => {
  const mine = await chrome.page(here, ann.cookie), theirs = await chrome.page(here, bob.cookie);
  await theirs.run("show('board');");
  await mine.run("show('board'); $('news-new').click();");
  await mine.until("document.querySelector('.news-write')", '글쓰기');
  await mine.run(`const [t, w] = document.querySelectorAll('.news-write input[aria-label=제목], .news-write textarea');
    t.value = '화면에서 쓴 글'; t.dispatchEvent(new Event('input')); w.value = '<b>굵게</b> https://example.com/a'; w.dispatchEvent(new Event('input'));
    const files = new DataTransfer(); files.items.add(new File(['붙임'], '붙임.txt')); const i = document.querySelector('.news-write input[type=file]'); i.files = files.files; i.onchange();
    document.querySelector('.news-write .main').click();`);
  await mine.until("!document.querySelector('.news-write') && document.querySelector('#news-body h2')?.textContent === '화면에서 쓴 글'", '올림');
  assert.equal(await mine.run("return localStorage['news:new'] ?? ''"), '');
  await theirs.until("[...document.querySelectorAll('.news-row strong')].some(s => s.textContent === '화면에서 쓴 글')", '다른 화면');
  await theirs.run("[...document.querySelectorAll('.news-row')].find(r => r.textContent.includes('화면에서 쓴 글')).click();");
  await theirs.until("document.querySelector('#news-body .words')?.textContent.startsWith('<b>굵게</b>') && document.querySelector('#news-body .words a') && document.querySelector('.news-files strong')?.textContent === '붙임.txt'", '글 내용');
  await theirs.run("$('news-word').value = '잘 봤습니다'; $('news-word').dispatchEvent(new Event('input')); $('news-say').requestSubmit();");
  await mine.until("document.querySelector('.news-comment .words')?.textContent === '잘 봤습니다'", '댓글이 바로 보임');
  assert.equal(await theirs.run("return $('news-word').value"), '');
});

test('쓰던 글과 댓글은 화면을 닫거나 새로 열어도 남음', { skip }, async () => {
  const page = await chrome.page(here, bob.cookie);
  await page.run("show('board'); $('news-new').click();");
  await page.until("document.querySelector('.news-write')", '글쓰기');
  await page.run("const t = document.querySelector('.news-write input[aria-label=제목]'); t.value = '쓰다 만 글'; t.dispatchEvent(new Event('input')); document.querySelector('.news-write').close();");
  await page.until("document.querySelector('#news-list .draft')", '목록에 쓰던 글');
  await page.run("location.reload();");
  await page.until("typeof state === 'object' && !!state && tab === 'board' && document.querySelector('#news-list .draft')", '다시 엶');
  await page.run("$('news-new').click();");
  await page.until("document.querySelector('.news-write input[aria-label=제목]')?.value === '쓰다 만 글'", '이어서 씀');
  await page.run("document.querySelector('.news-kept button').click();");
  await page.until("document.querySelectorAll('.news-write').length === 1 && document.querySelector('.news-write input[aria-label=제목]').value === ''", '지우고 새로');
  assert.equal(await page.run("return localStorage['news:new'] ?? ''"), '');
});

test('두 글을 잇달아 누르면 늦게 온 앞의 글이 뒤의 글을 덮지 않음', { skip }, async () => {
  const slow = await write(ann, '느린 글'), fast = await write(ann, '빠른 글'), page = await chrome.page(here, bob.cookie);
  await page.run(`show('board'); const real = api; api = async (...given) => { const got = await real(...given); if (given[1] === '/api/board/${slow}') await new Promise(done => setTimeout(done, 700)); return got; };
    const first = openNews(${slow}); await openNews(${fast}); await first;`);
  assert.equal(await page.run("return document.querySelector('#news-body h2').textContent"), '빠른 글');
  // 새로 받는 일이 방금 누른 글을 되돌리지도 않음
  await page.run(`newsAt = ${slow}; const again = newsAgain(); await new Promise(done => setTimeout(done, 200)); await openNews(${fast}); await again;`);
  assert.equal(await page.run("return document.querySelector('#news-body h2').textContent"), '빠른 글');
});

test('화면에서 투표를 붙여 올리고, 다른 사람이 누르면 바로 셈', { skip }, async () => {
  const mine = await chrome.page(here, ann.cookie), theirs = await chrome.page(here, bob.cookie);
  await mine.run("show('board'); $('news-new').click();");
  await mine.until("document.querySelector('.news-write')", '글쓰기');
  await mine.run(`const t = document.querySelector('.news-write input[aria-label=제목]'); t.value = '화면 투표'; t.dispatchEvent(new Event('input'));
    [...document.querySelectorAll('.news-write .news-tools button')].find(b => b.textContent.trim().endsWith('투표')).click();
    [...document.querySelectorAll('.news-write .news-poll-edit .text')].find(b => b.textContent.includes('더하기')).click();
    document.querySelectorAll('.news-write .choices input').forEach((c, i) => { c.value = ['가', '나', '다'][i]; c.dispatchEvent(new Event('input')); });
    document.querySelector('.news-write .main').click();`);
  await mine.until("document.querySelector('#news-body h2')?.textContent === '화면 투표' && document.querySelectorAll('.news-poll .pick').length === 3", '투표가 붙은 글');
  await theirs.run("show('board');");
  await theirs.until("[...document.querySelectorAll('.news-row')].some(r => r.textContent.includes('화면 투표'))", '다른 화면');
  await theirs.run("[...document.querySelectorAll('.news-row')].find(r => r.textContent.includes('화면 투표')).click();");
  await theirs.until("document.querySelectorAll('.news-poll .pick').length === 3", '투표 칸');
  await theirs.run("document.querySelectorAll('.news-poll .pick')[1].click();");
  await theirs.until("document.querySelectorAll('.news-poll .pick')[1].classList.contains('on')", '내가 고른 것');
  await mine.until("document.querySelectorAll('.news-poll .pick b')[1]?.textContent === '1' && document.querySelector('.news-poll .who')?.textContent === '보람'", '바로 셈');
});

test('화면에서 모임을 붙여 올리고, 다른 사람이 가요를 누르면 바로 보임', { skip }, async () => {
  const mine = await chrome.page(here, ann.cookie), theirs = await chrome.page(here, bob.cookie);
  await mine.run("show('board'); $('news-new').click();");
  await mine.until("document.querySelector('.news-write')", '글쓰기');
  await mine.run(`const t = document.querySelector('.news-write input[aria-label=제목]'); t.value = '화면 모임'; t.dispatchEvent(new Event('input'));
    [...document.querySelectorAll('.news-write .news-tools button')].find(b => b.textContent.trim().endsWith('모임')).click();
    const at = document.querySelector('.news-write input[type=datetime-local]'); at.value = localInput(Date.now() + 2 * 864e5); at.dispatchEvent(new Event('input'));
    const p = document.querySelector('.news-write input[aria-label=장소]'); p.value = '공원'; p.dispatchEvent(new Event('input'));
    document.querySelector('.news-write .main').click();`);
  await mine.until("document.querySelector('#news-body h2')?.textContent === '화면 모임' && document.querySelector('.news-meet .place')?.textContent === '공원'", '모임이 붙은 글');
  await theirs.run("show('board');");
  await theirs.until("[...document.querySelectorAll('.news-row')].some(r => r.textContent.includes('화면 모임') && r.querySelector('.news-when'))", '목록에 날짜');
  await theirs.run("[...document.querySelectorAll('.news-row')].find(r => r.textContent.includes('화면 모임')).click();");
  await theirs.until("document.querySelectorAll('.news-meet .go').length === 2", '모임 칸');
  await theirs.run("document.querySelectorAll('.news-meet .go')[0].click();");
  await theirs.until("document.querySelectorAll('.news-meet .go')[0].classList.contains('on')", '내 대답');
  await mine.until("document.querySelector('.news-meet .who')?.textContent === '가요: 보람'", '바로 보임');
});

test('화면에서 주인이 회비를 걷고, 이름을 누르면 낸 것이 다른 사람 화면에도 바로 보임', { skip }, async () => {
  const boss = await chrome.page(here, owner.cookie), theirs = await chrome.page(here, bob.cookie);
  await boss.run("show('board'); $('news-new').click();");
  await boss.until("document.querySelector('.news-write')", '글쓰기');
  await boss.run(`const t = document.querySelector('.news-write input[aria-label=제목]'); t.value = '화면 회비'; t.dispatchEvent(new Event('input'));
    [...document.querySelectorAll('.news-write .news-tools button')].find(b => b.textContent.trim().endsWith('회비')).click();
    const a = document.querySelector('.news-write input[aria-label="회비 금액"]'); a.value = '20000'; a.dispatchEvent(new Event('input'));
    document.querySelector('.news-write .main').click();`);
  await boss.until("document.querySelector('.news-dues strong')?.textContent === '회비 20,000원'", '회비가 붙은 글');
  await theirs.run("show('board'); $('news-new').click();");
  await theirs.until("document.querySelector('.news-write')", '글쓰기');
  assert.equal(await theirs.run("return [...document.querySelectorAll('.news-write .news-tools button')].some(b => b.textContent.includes('회비'))"), false); // 주인이 아니면 단추가 없음
  await theirs.run("document.querySelector('.news-write').close(); [...document.querySelectorAll('.news-row')].find(r => r.textContent.includes('화면 회비')).click();");
  await theirs.until("document.querySelector('.news-dues .mine')?.textContent === '나는 아직 안 냈습니다.' && !document.querySelector('.news-dues button.payer')", '보기만 함');
  await boss.run("[...document.querySelectorAll('.news-dues .payer')].find(b => b.textContent === '보람').click();");
  await theirs.until("document.querySelector('.news-dues .mine')?.textContent === '나는 냈습니다.'", '바로 보임');
});
