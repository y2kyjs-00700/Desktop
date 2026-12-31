// 지키기 시험: 보관한 것을 잃지 않는지, 주소를 함부로 버리지 않는지, 내보낸 사람이 못 들어오는지.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Person, base, cloud, codeIn, data, env, f, folder, freePort, here, sleep, start, startApp, stop, until } from './kit.mjs';

const turn = () => startApp(/함께 쓸 폴더/), owner = new Person(here), state = () => owner.ok('GET', '/api/state');
let app = await turn();
await owner.ok('POST', '/api/join', { code: codeIn(app.output), name: '주인', email: 'owner@example.com' });
await owner.ok('POST', `/api/rooms/${(await state()).rooms[0].id}/messages`, { text: '안녕' });
const on = () => until(async () => { const s = await state(); return s.cloud === 'on' && s; }, '클라우드');

const place = join(env.HOME, 'Library/CloudStorage/OneDrive-Personal'), spot = join(place, '모아 보관/파일');
const names = () => existsSync(spot) ? readdirSync(spot, { recursive: true }).map(n => n.normalize()).sort() : [];
const kept = path => { try { return readFileSync(join(spot, path), 'utf8'); } catch { return null; } };
const put = (path, text) => writeFileSync(join(folder, path), text);
const keep = async () => { const k = await owner.ok('GET', '/api/keep'); return !k.working && k; };

test('보관: 읽지 못하는 파일은 빼고 나머지를 다 넣음', async () => {
  mkdirSync(place, { recursive: true });
  mkdirSync(join(folder, '가'));
  for (const n of ['Photo.JPG', '하나.txt', '둘.txt', '가/안.txt']) put(n, n);
  put('잠김.txt', '비밀');
  chmodSync(join(folder, '잠김.txt'), 0);
  await owner.ok('PUT', '/api/keep', { place: 'OneDrive-Personal' });
  const done = await until(async () => { const k = await keep(); return k && k.last && k; }, '보관');
  assert.match(done.problem, /1개/);
  assert.deepEqual(names(), ['Photo.JPG', '가', '가/안.txt', '둘.txt', '하나.txt'].sort());
  assert.ok(existsSync(join(place, '모아 보관/대화/모두.txt')));
  chmodSync(join(folder, '잠김.txt'), 0o644);
  put('셋.txt', '셋');
  await until(() => kept('잠김.txt') === '비밀' && kept('셋.txt'), '풀린 파일도 보관');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
});

test('보관: 이름의 크고 작은 글자만 바꿔도 안 없어짐', async () => {
  await owner.ok('POST', '/api/move', { from: 'Photo.JPG', to: 'photo.jpg' });
  await until(() => names().includes('photo.jpg'), '새 이름');
  await sleep(500);
  assert.equal(kept('photo.jpg'), 'Photo.JPG');
  assert.equal(names().filter(n => /photo/i.test(n)).length, 1);
});

test('보관: 폴더가 안 열리거나 통째로 사라져도 보관한 것은 남음', async () => {
  chmodSync(join(folder, '가'), 0);
  put('넷.txt', '넷');
  await until(() => kept('넷.txt'), '넷');
  await until(async () => /1개/.test((await keep())?.problem), '못 읽은 폴더 알림');
  assert.equal(kept('가/안.txt'), '가/안.txt');
  chmodSync(join(folder, '가'), 0o755);
  await stop(app);
  const all = names();
  renameSync(folder, join(base, '옮긴 폴더'));
  app = await turn();
  put('다섯.txt', '다섯');
  await until(() => kept('다섯.txt'), '다섯');
  await sleep(500);
  assert.deepEqual(names(), [...all, '다섯.txt'].sort());
  rmSync(join(folder, '다섯.txt'));
  await until(() => !kept('다섯.txt'), '새 폴더에서 지운 것은 치움');
});

test('보관: 클라우드가 맥에서 떨어지면 멈추고 알리고, 다시 이으면 이어서 함', async () => {
  renameSync(place, join(base, '끊긴 클라우드'));
  put('여섯.txt', '여섯');
  await until(async () => /끊겨/.test((await keep())?.problem), '끊김 알림');
  assert.equal(existsSync(place), false); // 그 자리에 가짜 폴더를 만들지 않음
  renameSync(join(base, '끊긴 클라우드'), place);
  put('일곱.txt', '일곱');
  await until(() => kept('여섯.txt') && kept('일곱.txt'), '이어서 보관');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
  await owner.ok('PUT', '/api/keep', { place: '' });
});

const talks = join(place, '모아 보관/대화');
const send = async (name, bytes) => owner.ok('PUT', `/api/rooms/${(await state()).rooms[0].id}/media?name=${f(name)}`, bytes);

test('보관: 대화에 붙인 사진과 파일도 넣고, 지운 글의 것은 치움', async () => {
  const photo = await send('바다.jpg', new Uint8Array([1, 2, 3]));
  await owner.ok('PUT', '/api/keep', { place: 'OneDrive-Personal' });
  const at = join(talks, '모두 첨부', `${photo.n} 바다.jpg`);
  await until(() => existsSync(at), '붙인 사진 보관');
  assert.deepEqual([...readFileSync(at)], [1, 2, 3]);
  await owner.ok('DELETE', `/api/messages/${photo.n}`);
  await until(() => !existsSync(at), '지운 사진 치움');
});

test('보관: 잠근 파일도 넣고, 조각을 남기지 않음', async () => {
  put('00잠금.txt', '잠금');
  execFileSync('/usr/bin/chflags', ['uchg', join(folder, '00잠금.txt')]);
  try {
    put('잠금 뒤.txt', '뒤');
    await until(() => kept('00잠금.txt') === '잠금' && kept('잠금 뒤.txt') === '뒤', '잠근 파일과 그 뒤의 파일');
    await until(keep, '보관 끝');
    assert.deepEqual(readdirSync(spot, { recursive: true }).filter(n => /(^|\/)\./.test(n)), []);
  } finally { execFileSync('/usr/bin/chflags', ['nouchg', join(folder, '00잠금.txt')]); }
});

/** 원래 자리에는 들어가지만 클라우드 쪽에서는 경로가 너무 길어지는 파일 */
function tooDeep() {
  let deep = join(folder, '00깊음');
  while (Buffer.byteLength(deep) < 880) deep = join(deep, 'a'.repeat(100));
  deep = join(deep, 'b'.repeat(1005 - Buffer.byteLength(deep) - 7));
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'c.txt'), '깊음');
  return deep;
}

test('보관: 넣지 못하는 파일 하나가 있어도 나머지와 대화는 넣고, 몇 개 빠졌는지 알림', async () => {
  tooDeep();
  put('깊은 것 뒤.txt', '뒤');
  await owner.ok('POST', `/api/rooms/${(await state()).rooms[0].id}/messages`, { text: '깊은 것 뒤의 말' });
  await until(() => kept('깊은 것 뒤.txt') && readFileSync(join(talks, '모두.txt'), 'utf8').includes('깊은 것 뒤의 말'), '나머지 보관');
  const k = await until(async () => { const k = await keep(); return k?.problem && k; }, '알림');
  assert.match(k.problem, /1개/);
  assert.doesNotMatch(k.problem, /남은 공간/);
  rmSync(join(folder, '00깊음'), { recursive: true });
  put('깊은 것 치움.txt', '끝');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
});

test('보관: 못 넣는 파일이 있어도, 보관하는 동안 바뀐 파일을 바로 다시 넣음', async () => {
  tooDeep();
  mkdirSync(join(folder, '많이'));
  for (let i = 0; i < 6000; i++) writeFileSync(join(folder, '많이', `${i}.txt`), '처음');
  const first = await until(() => existsSync(join(spot, '많이')) && readdirSync(join(spot, '많이')).find(n => !n.startsWith('.')), '보관 시작');
  put(`많이/${first}`, '바뀐 것');
  assert.equal((await owner.ok('GET', '/api/keep')).working, true, '보관하는 동안 바꿔야 하는 시험');
  await until(() => kept(`많이/${first}`) === '바뀐 것', '바뀐 것도 보관');
  rmSync(join(folder, '00깊음'), { recursive: true });
  rmSync(join(folder, '많이'), { recursive: true });
  await until(() => !existsSync(join(spot, '많이')), '치움');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
});

test('보관: 옮긴 자리에 넣지 못하면 앞서 보관한 것을 남기고, 넣은 다음에 치움', async () => {
  put('옮길 것.txt', '소중');
  await until(() => kept('옮길 것.txt'), '보관');
  await until(keep, '보관 끝');
  renameSync(join(folder, '옮길 것.txt'), join(tooDeep(), '옮길 것.txt'));
  put('옮긴 뒤.txt', '뒤');
  await until(() => kept('옮긴 뒤.txt'), '다음 보관');
  await until(async () => /2개/.test((await keep())?.problem), '못 넣은 것 알림');
  assert.equal(kept('옮길 것.txt'), '소중');
  // 옮긴 자리에서 고쳐도 마찬가지
  writeFileSync(join(tooDeep(), '옮길 것.txt'), '고친 것');
  put('고친 뒤.txt', '뒤');
  await until(() => kept('고친 뒤.txt'), '고친 다음 보관');
  await until(async () => /2개/.test((await keep())?.problem), '못 넣은 것 알림');
  assert.equal(kept('옮길 것.txt'), '소중');
  mkdirSync(join(folder, '얕은 곳'));
  renameSync(join(tooDeep(), '옮길 것.txt'), join(folder, '얕은 곳/옮길 것.txt'));
  rmSync(join(folder, '00깊음'), { recursive: true });
  await until(() => kept('얕은 곳/옮길 것.txt') === '고친 것' && !kept('옮길 것.txt'), '새 자리에 넣고 앞의 것을 치움');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
});

test('보관: 같은 이름의 파일과 폴더가 서로 바뀌어도 새 자리에 넣고 앞의 것을 치움', async () => {
  const at = path => join(folder, path), those = () => names().filter(n => n.startsWith('회의록')), both = ['회의록', '회의록/중요.txt', '회의록/회의록'];
  put('회의록', '글');
  await until(() => kept('회의록') === '글', '보관');
  await until(keep, '보관 끝');
  renameSync(at('회의록'), at('잠깐'));
  mkdirSync(at('회의록'));
  renameSync(at('잠깐'), at('회의록/회의록'));
  put('회의록/중요.txt', '중요');
  await until(() => kept('회의록/회의록') === '글' && kept('회의록/중요.txt') === '중요' && those().join() === both.join(), '폴더 안에 넣음');
  await until(async () => (await keep())?.problem === null, '문제 없음');
  renameSync(at('회의록/회의록'), at('잠깐'));
  rmSync(at('회의록'), { recursive: true });
  renameSync(at('잠깐'), at('회의록'));
  await until(() => kept('회의록') === '글' && those().join() === '회의록', '다시 파일로 넣음');
  await until(async () => (await keep())?.problem === null, '문제 없음');
});

test('보관: 이름을 바꾼 폴더가 안 열리는 동안에는 앞서 보관한 것을 남기고, 따로 지운 것은 치움', async () => {
  mkdirSync(join(folder, '여름'));
  put('여름/a.txt', 'a');
  put('따로 지울 것.txt', '지움');
  await until(() => kept('여름/a.txt') && kept('따로 지울 것.txt'), '보관');
  await until(keep, '보관 끝');
  renameSync(join(folder, '여름'), join(folder, '겨울'));
  chmodSync(join(folder, '겨울'), 0);
  try {
    rmSync(join(folder, '따로 지울 것.txt'));
    await until(() => !kept('따로 지울 것.txt'), '지운 것 치움');
    await until(async () => (await keep())?.problem, '못 읽은 폴더 알림');
    assert.equal(kept('여름/a.txt'), 'a');
  } finally { chmodSync(join(folder, '겨울'), 0o755); }
  put('겨울 풀림.txt', '끝');
  await until(() => kept('겨울/a.txt') === 'a' && !kept('여름/a.txt'), '새 이름에 넣고 앞의 것을 치움');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
});

// 맥이 투명하게 압축해 둔 파일은 깔린 앱 안에 많음. 하나 베껴 씀.
const squeezed = execFileSync('/usr/bin/find', ['/Applications', '-maxdepth', '6', '-type', 'f', '-flags', '+compressed', '-size', '+8', '-size', '-200', '-print', '-quit'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
test('보관: 맥이 압축해 둔 파일도 내용이 그대로임', { skip: squeezed ? false : '압축된 파일이 없음' }, async () => {
  const to = join(folder, '압축.bin');
  execFileSync('/bin/cp', ['-c', squeezed, to]);
  assert.match(execFileSync('/usr/bin/stat', ['-f', '%Sf', to], { encoding: 'utf8' }), /compressed/);
  execFileSync('/usr/bin/chflags', ['uchg', to]); // 잠기기까지 한 것
  try {
    await until(() => existsSync(join(spot, '압축.bin')), '보관');
    const [was, now] = [to, join(spot, '압축.bin')].map(p => readFileSync(p));
    assert.ok(was.length > 0 && was.equals(now), `${was.length}바이트가 ${now.length}바이트로`);
    assert.doesNotMatch(execFileSync('/usr/bin/stat', ['-f', '%Sf', join(spot, '압축.bin')], { encoding: 'utf8' }), /uchg/);
  } finally { execFileSync('/usr/bin/chflags', ['nouchg', to]); }
});

test('보관: 이름이 풀어쓴 꼴인 폴더가 잠깐 안 열려도 보관한 것은 남음', async () => {
  const name = '가족사진'.normalize('NFD'), at = join(folder, name);
  mkdirSync(at);
  writeFileSync(join(at, 'a.txt'), 'a');
  await until(() => kept('가족사진/a.txt'), '보관');
  await until(keep, '보관 끝');
  chmodSync(at, 0);
  try {
    put('풀어쓴 것 뒤.txt', '뒤');
    await until(() => kept('풀어쓴 것 뒤.txt'), '다음 보관');
    await until(async () => /1개/.test((await keep())?.problem), '못 읽은 폴더 알림');
    assert.equal(kept('가족사진/a.txt'), 'a');
  } finally { chmodSync(at, 0o755); }
});

test('보관: 대화에 붙인 파일이 맥에서 안 읽혀도 보관한 것은 남기고 알림', async () => {
  const photo = await send('산.jpg', new Uint8Array([4, 5, 6])), at = join(talks, '모두 첨부', `${photo.n} 산.jpg`), media = join(data, 'media');
  await until(() => existsSync(at), '붙인 사진 보관');
  await until(async () => (await keep())?.problem === null, '보관 끝');
  chmodSync(media, 0);
  try {
    put('첨부 뒤.txt', '뒤');
    await until(() => kept('첨부 뒤.txt'), '다음 보관');
    await until(async () => /읽지 못한 .*1개/.test((await keep())?.problem), '못 읽은 첨부 알림');
    assert.deepEqual([...readFileSync(at)], [4, 5, 6]);
  } finally { chmodSync(media, 0o755); }
  put('첨부 풀림.txt', '끝');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
});

test('보관: 붙인 파일이 안 읽히는 동안 방 이름이 바뀌어도 앞서 보관한 것은 남음', async () => {
  const { id } = await owner.ok('POST', '/api/rooms', { name: '여행', members: [] }), media = join(data, 'media');
  const photo = await owner.ok('PUT', `/api/rooms/${id}/media?name=${f('강.jpg')}`, new Uint8Array([7, 8])), at = name => join(talks, `${name} 첨부`, `${photo.n} 강.jpg`);
  await until(() => existsSync(at('여행')), '붙인 사진 보관');
  await until(keep, '보관 끝');
  chmodSync(media, 0);
  try {
    await owner.ok('PATCH', `/api/rooms/${id}`, { name: '나들이' });
    put('이름 뒤.txt', '뒤');
    await until(() => kept('이름 뒤.txt') && existsSync(join(talks, '나들이.txt')), '다음 보관');
    await until(async () => (await keep())?.problem, '못 읽은 첨부 알림');
    assert.deepEqual([...readFileSync(at('여행'))], [7, 8]);
  } finally { chmodSync(media, 0o755); }
  put('이름 풀림.txt', '끝');
  await until(() => existsSync(at('나들이')) && !existsSync(at('여행')), '새 이름에 넣고 앞의 것을 치움');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
});

test('보관: 클라우드에서 먼저 지운 폴더가 있어도 그 뒤의 정리를 계속함', async () => {
  mkdirSync(join(folder, '가사진'));
  put('가사진/b.txt', 'b');
  put('지울것.txt', '지울것');
  await until(() => kept('가사진/b.txt') && kept('지울것.txt'), '보관');
  await until(keep, '보관 끝');
  rmSync(join(spot, '가사진'), { recursive: true });
  rmSync(join(folder, '가사진'), { recursive: true });
  rmSync(join(folder, '지울것.txt'));
  await until(() => !kept('지울것.txt'), '모아에서 지운 것을 클라우드에서도 치움');
  await until(async () => (await keep())?.problem === null, '문제 없음');
  await owner.ok('PUT', '/api/keep', { place: '' });
});

test('보관: 보관하는 도중에 함께 쓰는 폴더가 사라져도 보관한 것을 치우지 않고, 돌아오면 이어서 함', async () => {
  const many = join(folder, '많은 사진'), away = join(base, '뽑힌 디스크'), count = () => names().filter(n => n.startsWith('많은 사진/')).length;
  mkdirSync(many);
  for (let i = 0; i < 4000; i++) writeFileSync(join(many, `${i}.jpg`), '사진');
  await owner.ok('PUT', '/api/keep', { place: 'OneDrive-Personal' });
  await until(() => count() === 4000, '보관');
  await until(async () => (await keep())?.problem === null, '보관 끝');
  put('새 영상.mov', '영상');
  await until(async () => (await owner.ok('GET', '/api/keep')).working, '보관 시작');
  renameSync(folder, away);
  try {
    assert.match((await until(async () => { const k = await keep(); return k?.problem && k; }, '알림')).problem, /함께 쓰는 폴더/);
    assert.equal(count(), 4000);
    // 없는 동안 대화가 오가도 무엇을 보관했는지 잊지 않음
    await owner.ok('POST', `/api/rooms/${(await state()).rooms[0].id}/messages`, { text: '디스크 뺌' });
    await sleep(5500);
    assert.ok((await until(keep, '보관 끝')).count >= 4000);
  } finally { renameSync(away, folder); }
  rmSync(many, { recursive: true }); // 돌아온 것도, 그사이 바뀐 것도 저절로 알아챔
  await until(() => kept('새 영상.mov') && count() === 0, '이어서 보관하고, 그사이 지운 것 치움');
  await until(async () => (await keep())?.problem === null, '문제 사라짐');
});

test('보관: 끄느라 쓰다 만 조각은 다음에 치우고, 다른 숨은 파일은 그대로 둠', async () => {
  mkdirSync(join(folder, '조각'));
  put('조각/a.txt', 'a');
  await until(() => kept('조각/a.txt'), '보관');
  const piece = join(spot, '조각', `.${'0123456789abcdef'.repeat(2)}`), mine = join(spot, '.내 것'), seen = join(spot, '조각/.DS_Store');
  for (const file of [piece, mine, seen]) writeFileSync(file, '조각');
  await until(keep, '보관 끝');
  await stop(app);
  app = await turn();
  await until(() => !existsSync(piece), '조각 치움');
  assert.ok(existsSync(mine));
  rmSync(join(folder, '조각'), { recursive: true });
  await until(() => !existsSync(join(spot, '조각')), '파인더가 남긴 것만 있는 폴더도 치움');
  await until(async () => (await keep())?.problem === null, '문제 없음');
  rmSync(mine);
  await owner.ok('PUT', '/api/keep', { place: '' });
});

test('휴지통: 지운 자리에 다른 파일이 와도 되돌리면 예전 버전이 따라옴', async () => {
  const up = (path, text) => owner.ok('PUT', `/api/files?path=${f(path)}`, Buffer.from(text)), versions = path => owner.ok('GET', `/api/versions?path=${f(path)}`);
  const trashed = async path => (await owner.ok('GET', '/api/trash')).find(t => t.path === path).id;
  for (const text of ['하나', '둘', '셋']) await up('계획.txt', text);
  for (const text of ['새 하나', '새 둘']) await up('새것.txt', text);
  await owner.ok('DELETE', `/api/files?path=${f('계획.txt')}`);
  await owner.ok('POST', '/api/move', { from: '새것.txt', to: '계획.txt' });
  assert.equal((await versions('계획.txt')).length, 1);
  const { path } = await owner.ok('POST', `/api/trash/${await trashed('계획.txt')}`);
  assert.equal(path, '계획 (2).txt');
  const back = await versions(path);
  assert.equal(back.length, 2);
  assert.equal(await (await owner.call('GET', `/api/download?path=${f(path)}&version=${back[0].id}`)).text(), '둘');
  assert.equal((await versions('계획.txt')).length, 1);
  // 폴더째 지웠다 되돌려도 마찬가지
  for (const text of ['가', '나']) await up('묶음/안/글.txt', text);
  await owner.ok('DELETE', `/api/files?path=${f('묶음')}`);
  await up('묶음/안/글.txt', '딴것');
  assert.equal((await versions('묶음/안/글.txt')).length, 0); // 새로 올린 것은 지운 것과 상관없음
  assert.equal((await owner.ok('POST', `/api/trash/${await trashed('묶음')}`)).path, '묶음 (2)');
  assert.equal((await versions('묶음 (2)/안/글.txt')).length, 1);
  // 아주 없애면 버전도 없어짐
  await owner.ok('DELETE', `/api/files?path=${f('묶음 (2)')}`);
  const id = await trashed('묶음 (2)'), left = () => readdirSync(join(data, 'versions')).filter(n => n.includes(id));
  assert.equal(left().length, 1);
  await owner.ok('DELETE', `/api/trash/${id}`);
  assert.equal(left().length, 0);
});

test('휴지통: 잠긴 예전 버전이 섞여 있어도 되돌리고 아주 없앨 수 있음', async () => {
  const up = text => owner.call('PUT', `/api/files?path=${f('잠긴 계획.txt')}`, Buffer.from(text)), at = join(folder, '잠긴 계획.txt');
  const versions = async () => (await owner.ok('GET', `/api/versions?path=${f('잠긴 계획.txt')}`)).length;
  const toss = async () => { await owner.ok('DELETE', `/api/files?path=${f('잠긴 계획.txt')}`); return (await owner.ok('GET', '/api/trash')).find(t => t.path === '잠긴 계획.txt').id; };
  for (const text of ['하나', '둘', '셋']) assert.equal((await up(text)).status, 200);
  execFileSync('/usr/bin/chflags', ['uchg', at]);
  await up('넷'); // 잠겨서 안 올라가지만 잠긴 예전 버전이 남음
  execFileSync('/usr/bin/chflags', ['nouchg', at]);
  const had = await versions();
  assert.equal(had, 3);
  await owner.ok('POST', `/api/trash/${await toss()}`);
  assert.equal(await versions(), had);
  // 되돌릴 자리에 다른 버전이 남아 있으면 합침
  let id = await toss();
  for (const text of ['딴 하나', '딴 둘']) await up(text);
  rmSync(at);
  assert.equal((await owner.ok('POST', `/api/trash/${id}`)).path, '잠긴 계획.txt');
  assert.equal(await versions(), had + 1);
  id = await toss();
  await owner.ok('DELETE', `/api/trash/${id}`);
  assert.equal(readdirSync(join(data, 'versions')).some(n => n.includes(id)), false);
});

test('버전: 잠긴 예전 버전으로도 되돌리고, 오래된 것은 치우고, 잠긴 조각이 남아 있어도 켜짐', async () => {
  const path = f('잠긴 되돌리기.txt'), at = join(folder, '잠긴 되돌리기.txt'), left = join(folder, '.moa-uploads/left');
  const up = text => owner.call('PUT', `/api/files?path=${path}`, Buffer.from(text)), versions = () => owner.ok('GET', `/api/versions?path=${path}`);
  const shelves = () => readdirSync(join(data, 'versions'), { recursive: true }).map(n => join(data, 'versions', n));
  await up('하나');
  await up('둘');
  const [{ id }] = await versions(), old = shelves().find(n => n.endsWith(id));
  execFileSync('/usr/bin/chflags', ['uchg', old]); // 전에 만든 잠긴 버전
  await owner.ok('POST', `/api/restore?path=${path}&version=${id}`);
  assert.equal(readFileSync(at, 'utf8'), '하나');
  for (let i = 0; i < 12; i++) assert.equal((await up(`글 ${i}`)).status, 200, `${i}번째 올리기`);
  assert.equal((await versions()).length, 10);
  // 잠긴 파일에 올리면 거절되지만, 남는 버전은 잠겨 있지 않음
  execFileSync('/usr/bin/chflags', ['uchg', at]);
  await up('안 됨');
  execFileSync('/usr/bin/chflags', ['nouchg', at]);
  assert.doesNotMatch(execFileSync('/bin/ls', ['-lOR', join(data, 'versions')], { encoding: 'utf8' }), /uchg/);
  // 옮겨 갈 자리에 남아 있던 잠긴 버전
  const go = (name, text) => owner.ok('PUT', `/api/files?path=${f(name)}`, Buffer.from(text)), had = new Set(shelves());
  for (const text of ['앞 하나', '앞 둘']) await go('자리.txt', text);
  execFileSync('/usr/bin/chflags', ['uchg', shelves().find(n => !had.has(n) && /\/\d{19}$/.test(n))]);
  rmSync(join(folder, '자리.txt'));
  for (const text of ['딴 하나', '딴 둘', '딴 셋']) await go('딴것.txt', text);
  await owner.ok('POST', '/api/move', { from: '딴것.txt', to: '자리.txt' });
  assert.equal((await owner.ok('GET', `/api/versions?path=${f('자리.txt')}`)).length, 2);
  writeFileSync(left, '조각');
  execFileSync('/usr/bin/chflags', ['uchg', left]);
  await stop(app);
  try { app = await turn(); } finally { if (existsSync(left)) execFileSync('/usr/bin/chflags', ['nouchg', left]); }
  assert.equal(existsSync(left), false);
});

test('휴지통: 잠긴 것이 든 폴더도 아주 없애고, 못 없애는 것이 있어도 나머지는 열림', async () => {
  const list = () => owner.ok('GET', '/api/trash'), up = path => owner.ok('PUT', `/api/files?path=${f(path)}`, Buffer.from(path));
  const toss = async path => { await owner.ok('DELETE', `/api/files?path=${f(path)}`); return (await list()).find(t => t.path === path).id; };
  const outside = join(base, '밖.txt');
  writeFileSync(outside, '밖');
  execFileSync('/usr/bin/chflags', ['uchg', outside]);
  try {
    await up('잠긴 묶음/속/a.txt');
    execFileSync('/bin/ln', ['-s', outside, join(folder, '잠긴 묶음/길')]);
    execFileSync('/usr/bin/chflags', ['uchg', join(folder, '잠긴 묶음/속/a.txt'), join(folder, '잠긴 묶음/속')]);
    const locked = await toss('잠긴 묶음');
    await owner.ok('DELETE', `/api/trash/${locked}`);
    assert.equal(existsSync(join(folder, '.moa-trash', locked)), false);
    assert.match(execFileSync('/bin/ls', ['-lO', outside], { encoding: 'utf8' }), /uchg/); // 링크가 가리키는 바깥 것은 건드리지 않음
  } finally { execFileSync('/usr/bin/chflags', ['nouchg', outside]); }
  // 30일이 지났는데 치울 수 없는 것
  await up('못 치움/a.txt');
  await up('되돌릴 것.txt');
  const stuck = await toss('못 치움'), fine = await toss('되돌릴 것.txt'), note = join(folder, '.moa-trash', `${stuck}.json`), inside = join(folder, '.moa-trash', stuck, '못 치움');
  writeFileSync(note, readFileSync(note, 'utf8').replace(/"at":"\d{4}/, '"at":"2020'));
  chmodSync(inside, 0o555);
  try {
    assert.deepEqual((await list()).filter(t => [stuck, fine].includes(t.id)).map(t => t.id), [fine]);
    await owner.ok('POST', `/api/trash/${fine}`);
  } finally { chmodSync(inside, 0o755); }
  await list();
  assert.equal(existsSync(note), false);
});

test('이미 있는 사람의 이메일로 부르면 주소를 만들기 전에 주인에게 물음', async () => {
  await on();
  const bad = new Person(here), victim = new Person(here);
  await bad.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '나쁜이', email: 'bad@example.com' });
  await bad.ok('PUT', '/api/me', { name: '나쁜이', email: 'victim@example.com' });
  const { id } = (await bad.ok('GET', '/api/state')).me, before = (await state()).invites.length;
  assert.deepEqual(await owner.ok('POST', `/api/invites?email=${f('Victim@example.com')}`), { taken: { id, name: '나쁜이' } });
  assert.equal((await state()).invites.length, before);
  // 주인이 그 사람이 맞다고 하면 그 사람의 다른 기기로 들어옴
  const { url } = await owner.ok('POST', `/api/invites?email=${f('victim@example.com')}&member=${id}`);
  await victim.ok('POST', '/api/join', { code: codeIn(url) });
  assert.equal((await victim.ok('GET', '/api/state')).me.id, id);
  // 묻는 사이에 그 이메일의 주인이 바뀌었으면 만들지 않음
  await bad.ok('PUT', '/api/me', { name: '나쁜이', email: 'moved@example.com' });
  await owner.fails(409, 'POST', `/api/invites?email=${f('victim@example.com')}&member=${id}`);
  await owner.ok('DELETE', `/api/people/${id}`);
});

test('같은 이메일로 마구 두드려도 먼저 물은 사람은 남고, 주인에게는 몇 번만 알림', async () => {
  const jin = new Person(here), flood = new Person(here), mail = 'jin@example.com';
  await jin.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '진', email: mail });
  const first = await jin.ok('POST', '/api/knock', { email: mail });
  const second = await jin.ok('POST', '/api/knock', { email: mail, was: first.id }); // 같은 사람이 다시 물으면 앞의 것을 갈음함
  assert.deepEqual((await state()).knocks.map(k => k.number), [second.number]);
  await owner.live();
  await sleep(300);
  owner.events.length = 0;
  for (let i = 0; i < 40; i++) assert.deepEqual(Object.keys(await flood.ok('POST', '/api/knock', { email: mail })), ['id', 'number']);
  await sleep(300);
  assert.ok(owner.events.filter(e => e.type === 'people').length <= 3, `알림 ${owner.events.length}번`);
  const { knocks } = await state();
  assert.equal(knocks.length, 3);
  await owner.ok('POST', `/api/knocks/${knocks.find(k => k.number === second.number).key}`, { yes: true });
  const { code } = await jin.ok('GET', `/api/knock/${second.id}`);
  await jin.ok('POST', '/api/join', { code });
  assert.equal((await state()).knocks.length, 0); // 들였으면 같은 이메일의 나머지는 치움
  owner.socket.close();
});

test('앞의 번호표를 붙여 되풀이해 두드려도 주인에게는 몇 번만 알림', async () => {
  const han = new Person(here), flood = new Person(here), mail = 'han@example.com';
  await han.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '한', email: mail });
  await owner.live();
  await sleep(300);
  owner.events.length = 0;
  let was;
  for (const end = Date.now() + 8000; Date.now() < end; await sleep(100)) was = (await flood.ok('POST', '/api/knock', { email: mail, was })).id;
  const told = owner.events.filter(e => e.type === 'people').length;
  assert.ok(told >= 3 && told <= 5, `알림 ${told}번`);
  await owner.ok('POST', `/api/knocks/${(await state()).knocks.find(k => k.email === mail).key}`, { yes: false }); // 뒤의 시험에 남지 않게
  owner.socket.close();
});

test('이미 답한 물음은 뒤늦게 또 알리지 않음', async () => {
  const bae = new Person(here), mail = 'bae@example.com';
  await bae.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '배', email: mail });
  let was;
  for (let i = 0; i < 4; i++) was = (await bae.ok('POST', '/api/knock', { email: mail, was })).id;
  await owner.ok('POST', `/api/knocks/${(await state()).knocks.find(k => k.email === mail).key}`, { yes: false });
  await owner.live();
  await sleep(300);
  owner.events.length = 0;
  await sleep(5500);
  assert.equal(owner.events.filter(e => e.type === 'people').length, 0);
  owner.socket.close();
});

test('남이 같은 이메일로 먼저 여러 번 두드려도 나중에 물은 사람이 주인에게 보임', async () => {
  const yun = new Person(here), other = new Person(here), mail = 'yun@example.com', ask = who => who.ok('POST', '/api/knock', { email: mail });
  await yun.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '윤', email: mail });
  const first = await ask(other);
  for (let i = 0; i < 4; i++) await ask(other);
  await owner.live();
  await sleep(300);
  owner.events.length = 0;
  const mine = await ask(yun), seen = (await state()).knocks.filter(k => k.email === mail);
  assert.equal(seen.length, 3);
  assert.ok(seen.some(k => k.number === mine.number) && seen.some(k => k.number === first.number));
  await until(() => owner.events.some(e => e.type === 'people'), '주인에게 알림');
  await owner.ok('POST', `/api/knocks/${seen.find(k => k.number === mine.number).key}`, { yes: true });
  await yun.ok('POST', '/api/join', { code: (await yun.ok('GET', `/api/knock/${mine.id}`)).code });
  owner.socket.close();
});

test('메시지가 이십만 개 있어도 금방 켜짐', async () => {
  const many = join(base, 'many'), go = async () => start(['--port', await freePort(), '--folder', join(base, 'many files'), '--data', many, '--no-open'], /함께 쓸 폴더/);
  await stop(await go());
  const { rooms: [{ id }] } = JSON.parse(readFileSync(join(many, 'state.json'), 'utf8'));
  appendFileSync(join(many, 'messages.jsonl'), Array.from({ length: 2e5 }, (_, i) => JSON.stringify({ n: i + 1, room: id, from: 'x', name: '가', at: '2026-01-01T00:00:00+00:00', text: `글 ${i}` })).join('\n') + '\n');
  const at = Date.now(), big = await go(), took = Date.now() - at;
  await stop(big);
  assert.ok(took < 10000, `${took}밀리초`);
});

test('내보낸 사람은 전에 보낸 메일로도 못 들어옴', async () => {
  await on();
  const mail = codeIn((await owner.ok('POST', `/api/invites?email=${f('seo@example.com')}`)).url), link = async () => codeIn((await owner.ok('POST', '/api/invites')).url);
  const seo = new Person(here), later = new Person(here);
  await seo.ok('POST', '/api/join', { code: await link(), name: '서준', email: 'seo@example.com' });
  await later.fails(403, 'POST', '/api/join', { code: mail, name: '서준2' }); // 들어왔으면 메일로 보낸 것은 끝남
  await owner.ok('POST', `/api/invites?email=${f('new@example.com')}`);
  await seo.ok('PUT', '/api/me', { name: '서준', email: 'new@example.com' });
  assert.equal((await state()).invites.some(i => i.email), false);
  await owner.ok('DELETE', `/api/people/${(await seo.ok('GET', '/api/state')).me.id}`);
  await seo.fails(401, 'GET', '/api/state');
  assert.equal((await state()).invites.length, 0);
});

test('모르는 이메일을 아무리 두드려도 아는 사람은 들어올 수 있음', async () => {
  const min = new Person(here), outsider = new Person(here);
  await min.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '민수', email: 'min@example.com' });
  for (let i = 0; i < 130; i++) await outsider.ok('POST', '/api/knock', { email: `x${i}@example.com` });
  await outsider.ok('POST', '/api/knock', { email: 'min@example.com' });
  assert.deepEqual((await state()).knocks.map(k => k.name), ['민수']);
});

test('들어온 사람이 이상한 주소를 열거나 길이 막혀도 쓰던 주소를 버리지 않음', async () => {
  const { road } = await on(), lent = cloud.lent.length;
  const as = async secret => {
    await stop(app);
    const file = join(data, 'cloud.json'), was = JSON.parse(readFileSync(file, 'utf8')), { t } = JSON.parse(Buffer.from(was.token, 'base64').toString());
    writeFileSync(file, JSON.stringify({ ...was, token: Buffer.from(JSON.stringify({ a: 'a', t, s: secret })).toString('base64') }));
    app = await turn();
  };
  await as('noisy');
  await on();
  await sleep(1500);
  assert.equal((await on()).road.url, road.url);
  await as('blocked');
  const stuck = await until(async () => { const s = await state(); return s.road.problem && s; }, '막힌 인터넷 알림');
  assert.match(stuck.road.problem, /다른 와이파이/);
  assert.equal(stuck.road.url, road.url);
  await as('ok');
  assert.equal((await on()).road.url, road.url);
  assert.equal(cloud.lent.length, lent);
});
