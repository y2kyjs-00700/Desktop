// 지키기 시험: 보관한 것을 잃지 않는지, 주소를 함부로 버리지 않는지, 내보낸 사람이 못 들어오는지.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Person, base, cloud, codeIn, data, env, f, folder, here, sleep, startApp, stop, until } from './kit.mjs';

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
