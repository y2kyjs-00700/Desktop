// 모아를 임시 폴더에서 실제로 켜서 처음부터 끝까지 써 봄. 실행: dotnet build -c Release && node --test test/e2e.mjs test/guard.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { Person, base, board, cloud, codeIn, data, dll, env, f, folder, freePort, here, macAgent, outside, port, relayPort, running, sleep, start, startApp, stop, until } from './kit.mjs';

const relay = await start(['relay', '--port', relayPort], /중계가/);
let app = await startApp(/함께 쓸 폴더/);
const owner = new Person(here), friend = new Person(outside), stranger = new Person(here);
let room;

test('주인이 들어오고 주소는 한 번만 쓰임', async () => {
  const code = codeIn(app.output);
  assert.deepEqual(await owner.ok('POST', '/api/join', { code, name: '' }), { needName: true, owner: true, email: null });
  await owner.ok('POST', '/api/join', { code, name: '주인' });
  assert.match(owner.setCookie, /httponly/i);
  assert.match(owner.setCookie, /samesite=strict/i);
  await stranger.fails(403, 'POST', '/api/join', { code, name: '도둑' });
  const state = await owner.ok('GET', '/api/state');
  assert.equal(state.me.owner, true);
  await owner.fails(400, 'PUT', '/api/relay', { url: 'http://example.com', key: env.MOA_RELAY_KEY });
  await owner.fails(400, 'PUT', '/api/relay', { url: outside, key: 'short' });
  await owner.ok('PUT', '/api/relay', { url: outside, key: 'x'.repeat(30) });
  await sleep(300);
  assert.equal((await owner.ok('GET', '/api/state')).cloud, 'waiting');
  await owner.ok('PUT', '/api/relay', { url: outside, key: env.MOA_RELAY_KEY });
  await until(async () => (await owner.ok('GET', '/api/state')).cloud === 'on', '중계 연결');
  room = state.rooms[0].id;
  await owner.live();
});

test('이름만 적으면 클라우드에 이어지고, 껐다 켜도 주소가 그대로임', async () => {
  // 앞에서 내 서버를 이으며 쉬게 했던 클라우드를 다시 씀. 뒤의 시험들은 내 서버로 함.
  await owner.ok('PUT', '/api/relay', { url: '' });
  const on = () => until(async () => { const s = await owner.ok('GET', '/api/state'); return s.cloud === 'on' && s; }, '클라우드');
  const first = await on();
  const host = cloud.lent.at(-1), lent = cloud.lent.length; // 앞에서 내 서버로 바꿀 때 받다 만 것이 있을 수 있음
  assert.equal(first.road.url, `http://${host}/`);
  const phone = new Person(first.road.url.slice(0, -1));
  await phone.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '아이폰' });
  const id = (await phone.ok('GET', '/api/state')).me.id;
  assert.equal(statSync(join(data, 'cloud.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(data, 'signpost.json')).mode & 0o777, 0o600);
  // 주소가 바뀌어도 따라올 준비. 알림판에는 잠근 주소만 있고, 받은 열쇠로만 풀림
  const pass = randomBytes(24).toString('hex'), way = await phone.ok('PUT', '/api/way', { pass });
  await phone.fails(400, 'PUT', '/api/way', { pass: 'short' });
  await new Person(phone.site).fails(401, 'PUT', '/api/way', { pass });
  const posted = async () => {
    const note = board.notes.get(way.sign), all = Buffer.from(note?.content ?? '', 'base64');
    if (!note) return '';
    assert.ok(!JSON.stringify(note).includes('localhost'));
    const key = await webcrypto.subtle.importKey('raw', Buffer.from(way.key, 'base64'), 'AES-GCM', false, ['decrypt']);
    return Buffer.from(await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12) }, key, all.subarray(12))).toString();
  };
  assert.deepEqual(way.boards, [board.url]);
  await until(async () => await posted() === first.road.url, '알림판에 적힘');

  await owner.ok('PUT', '/api/cloud', { on: false });
  await until(async () => (await owner.ok('GET', '/api/state')).cloud === 'off', '꺼짐');
  await assert.rejects(phone.call('GET', '/api/state'));
  await owner.fails(409, 'POST', '/api/invites');
  await stop(app);
  app = await startApp(/함께 쓸 폴더/);
  assert.equal((await owner.ok('GET', '/api/state')).cloud, 'off'); // 끈 것은 껐다 켜도 꺼져 있음
  await owner.ok('PUT', '/api/cloud', { on: true });
  await on();
  await stop(app);
  app = await startApp(/함께 쓸 폴더/);
  await on();
  assert.equal((await phone.ok('GET', '/api/state')).me.id, id); // 쓰던 주소와 로그인 그대로
  assert.equal(cloud.lent.length, lent);

  // 클라우드가 주소를 거둬 갔으면 새 주소를 받고, 새 주소를 보내야 할 사람을 알려 줌
  await stop(app);
  const kept = JSON.parse(readFileSync(join(data, 'cloud.json'), 'utf8'));
  writeFileSync(join(data, 'cloud.json'), JSON.stringify({ ...kept, token: Buffer.from(JSON.stringify({ a: 'a', t: '1', s: 'gone' })).toString('base64') }));
  app = await startApp(/함께 쓸 폴더/);
  const moved = await on();
  assert.equal(cloud.lent.length, lent + 1);
  assert.equal(moved.road.url, `http://${cloud.lent.at(-1)}/`);
  assert.deepEqual(moved.people.filter(p => p.lost).map(p => p.name), ['아이폰']);
  await until(async () => await posted() === moved.road.url, '새 주소가 알림판에 적힘');
  const followed = new Person(moved.road.url.slice(0, -1));
  await followed.fails(401, 'POST', '/api/back', { pass: 'x'.repeat(48) });
  await followed.ok('POST', '/api/back', { pass });
  assert.equal((await followed.ok('GET', '/api/state')).me.id, id);
  const twice = new Person(followed.site); // 옛 주소를 또 열어도 됨. 앞의 로그인은 새것으로 바뀜
  await twice.ok('POST', '/api/back', { pass });
  await twice.ok('GET', '/api/state');
  await followed.fails(401, 'GET', '/api/state');
  const twin = new Person(followed.site), other = new Person(followed.site); // 한 기기에서 다른 사람이 들어왔으면 나중 사람으로 따라옴
  await other.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '나중' });
  await other.ok('PUT', '/api/way', { pass });
  assert.deepEqual(await owner.ok('POST', '/api/back', { pass }), { moved: false }); // 이미 들어온 기기는 주소에 적힌 표를 쓰지 않음
  assert.equal((await owner.ok('GET', '/api/state')).me.owner, true);
  assert.deepEqual(await twin.ok('POST', '/api/back', { pass }), { moved: true });
  assert.equal((await twin.ok('GET', '/api/state')).me.name, '나중');
  assert.equal((await twice.ok('GET', '/api/state')).me.id, id);
  await owner.ok('DELETE', `/api/people/${(await twin.ok('GET', '/api/state')).me.id}`);
  const again = new Person(moved.road.url.slice(0, -1));
  await again.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', `/api/invites?member=${id}`)).url) });
  assert.equal((await again.ok('GET', '/api/state')).me.id, id);
  assert.equal((await owner.ok('GET', '/api/state')).people.some(p => p.lost), false);
  await owner.ok('DELETE', `/api/people/${id}`);
  await new Person(followed.site).fails(401, 'POST', '/api/back', { pass }); // 내보낸 사람은 따라오지 못함
  await owner.ok('PUT', '/api/relay', { url: outside, key: env.MOA_RELAY_KEY });
  await until(async () => (await owner.ok('GET', '/api/state')).cloud === 'on', '내 서버');
  await assert.rejects(again.call('GET', '/api/state')); // 길은 하나만 열어 둠
  await owner.live();
});

test('이메일로 부르고, 이메일로 다시 들어옴', async () => {
  const state = () => owner.ok('GET', '/api/state');
  for (const email of ['x', 'a@b', 'a b@c.kr', 'a@b@c.kr', 'a@c.kr,b@c.kr']) await owner.fails(400, 'POST', `/api/invites?email=${f(email)}`);
  const first = codeIn((await owner.ok('POST', `/api/invites?email=${f(' Bora@Example.com ')}`)).url), second = codeIn((await owner.ok('POST', `/api/invites?email=${f('bora@example.com')}`)).url);
  assert.deepEqual((await state()).invites.map(i => i.email), ['bora@example.com']);
  const bora = new Person(outside), again = new Person(outside), nobody = new Person(outside);
  await bora.fails(403, 'POST', '/api/join', { code: first, name: '보라' }); // 다시 보내면 앞의 메일은 못 씀
  assert.deepEqual(await bora.ok('POST', '/api/join', { code: second }), { needName: true, owner: false, email: 'bora@example.com' });
  await bora.ok('POST', '/api/join', { code: second, name: '보라', email: 'other@example.com' });
  const me = (await bora.ok('GET', '/api/state')).me;
  assert.equal(me.email, 'bora@example.com'); // 메일로 부른 그 이메일로만 들어옴
  assert.equal((await bora.ok('GET', '/api/state')).people.some(p => p.email), false); // 남의 이메일은 주인만 봄
  assert.ok((await state()).people.some(p => p.email === 'bora@example.com'));
  const open = codeIn((await owner.ok('POST', '/api/invites')).url);
  await nobody.fails(409, 'POST', '/api/join', { code: open, name: '딴사람', email: 'BORA@example.com' });
  await nobody.fails(400, 'POST', '/api/join', { code: open, name: '딴사람', email: 'x' });

  // 다른 기기에서 이메일로 두드리면 주인이 번호를 보고 들임
  const knock = await again.ok('POST', '/api/knock', { email: 'Bora@example.com' });
  assert.equal((await again.ok('GET', `/api/knock/${knock.id}`)).code, null);
  const strange = await nobody.ok('POST', '/api/knock', { email: 'who@example.com' }); // 모르는 이메일이어도 똑같이 답하고 주인에게는 안 물음
  assert.deepEqual(Object.keys(strange), Object.keys(knock));
  const [asked, ...more] = (await state()).knocks;
  assert.equal(more.length, 0);
  assert.deepEqual([asked.name, asked.email, asked.number], ['보라', 'bora@example.com', knock.number]);
  assert.equal((await bora.ok('GET', '/api/state')).knocks, null);
  await bora.fails(403, 'POST', `/api/knocks/${asked.key}`, { yes: true });
  await nobody.fails(401, 'POST', `/api/knocks/${asked.key}`, { yes: true });
  await owner.ok('POST', `/api/knocks/${asked.key}`, { yes: true });
  await owner.fails(404, 'POST', `/api/knocks/${asked.key}`, { yes: true });
  const { code } = await again.ok('GET', `/api/knock/${knock.id}`);
  assert.equal((await again.ok('GET', `/api/knock/${knock.id}`)).code, null); // 코드는 한 번만 줌
  await again.ok('POST', '/api/join', { code });
  assert.equal((await again.ok('GET', '/api/state')).me.id, me.id);
  const no = await nobody.ok('POST', '/api/knock', { email: 'bora@example.com' });
  await owner.ok('POST', `/api/knocks/${(await state()).knocks[0].key}`, { yes: false });
  await nobody.fails(403, 'GET', `/api/knock/${no.id}`);
  await nobody.fails(403, 'POST', '/api/knock', { email: 'bora@example.com' });
  assert.equal((await state()).knocks.length, 0); // 방금 돌려보낸 이메일로는 다시 묻지 않고 그렇다고 알려 줌
  await nobody.fails(400, 'POST', '/api/knock', { email: 'x' });
  await owner.ok('DELETE', `/api/people/${me.id}`);
  for (const i of (await state()).invites) await owner.ok('DELETE', `/api/invites/${i.id}`);
});

test('내 이메일 계정 클라우드에 파일과 내 대화를 한 벌 더 둠', async () => {
  const keep = () => owner.ok('GET', '/api/keep'), state = await owner.ok('GET', '/api/state');
  const spot = join(env.HOME, 'Library/CloudStorage/GoogleDrive-hong@example.com/내 드라이브/모아 보관'), kept = path => { try { return readFileSync(join(spot, path), 'utf8'); } catch { return null; } };
  assert.deepEqual((await keep()).places, [{ id: 'icloud', service: '아이클라우드', account: null }, { id: 'GoogleDrive-hong@example.com', service: '구글 드라이브', account: 'hong@example.com' }]);
  await owner.fails(404, 'PUT', '/api/keep', { place: '../..' });
  await owner.ok('PUT', `/api/files?path=${f('보관/표.txt')}`, new TextEncoder().encode('하나'));
  await owner.ok('POST', `/api/rooms/${state.rooms[0].id}/messages`, { text: '보관될 말' });
  await owner.ok('PUT', '/api/keep', { place: 'GoogleDrive-hong@example.com' });
  await until(() => kept('파일/보관/표.txt') === '하나' && kept('대화/모두.txt')?.includes('주인: 보관될 말'), '처음 보관');
  writeFileSync(join(spot, '내가 둔 것.txt'), '그대로');
  await owner.ok('PUT', `/api/files?path=${f('보관/표.txt')}`, new TextEncoder().encode('하나 둘'));
  await until(() => kept('파일/보관/표.txt') === '하나 둘', '바뀐 것 보관');
  await owner.ok('DELETE', `/api/files?path=${f('보관')}`);
  await until(() => !existsSync(join(spot, '파일/보관')), '지운 것 치움');
  assert.equal(kept('내가 둔 것.txt'), '그대로');
  const done = await until(async () => { const k = await keep(); return !k.working && k.last && k; }, '끝');
  assert.equal(done.problem, null);
  await owner.ok('PUT', '/api/keep', { place: '' });
  assert.ok(kept('대화/모두.txt')); // 그만두어도 보관한 것은 남음
  for (const t of await owner.ok('GET', '/api/trash')) await owner.ok('DELETE', `/api/trash/${t.id}`);
});

test('화면 파일들을 이어 붙여도 이름이 겹치지 않음', () => {
  const ui = join(import.meta.dirname, '../ui'), order = [...readFileSync(join(ui, 'index.html'), 'utf8').matchAll(/<script[^>]* src="\/?([^"]+)"/g)].map(m => m[1]);
  assert.ok(order.length > 5);
  new Script(order.map(name => readFileSync(join(ui, name), 'utf8')).join('\n')); // 한 이름을 두 파일에서 쓰면 뒤의 파일이 통째로 안 돎
});

test('맥이 꺼져 있을 때 여는 화면에 빠진 것이 없음', async () => {
  const [page, keeper] = await Promise.all(['/', '/sw.js'].map(async path => (await fetch(here + path)).text()));
  const kept = new Set(keeper.match(/shell = \[(.*?)\]/)[1].split(', ').map(p => p.slice(1, -1)));
  for (const [, path] of page.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css|svg))"/g)) assert.ok(kept.has(path), path);
  for (const path of [...kept, '/icon.png', '/app.webmanifest']) assert.equal((await fetch(here + path)).status, 200, path);
  assert.equal((await fetch(`${here}/mark.svg`)).headers.get('access-control-allow-origin'), '*');
  for (const path of ['/api/state', '/f/nothing']) assert.equal((await fetch(here + path)).headers.get('access-control-allow-origin'), null, path); // 화면만 열어 두고 자료는 안 엶
});

test('모아가 갑자기 죽어도 클라우드 프로그램이 남지 않음', async () => {
  const other = join(base, 'other'), port = await freePort();
  const child = await start(['--port', port, '--folder', join(other, 'shared'), '--data', join(other, 'data'), '--no-open'], /함께 쓸 폴더/);
  const one = new Person(`http://localhost:${port}`);
  await one.ok('POST', '/api/join', { code: codeIn(child.output), name: '혼자' });
  const site = await until(async () => { const s = await one.ok('GET', '/api/state'); return s.cloud === 'on' && s.road.url; }, '클라우드');
  assert.equal((await fetch(site)).status, 200);
  child.kill('SIGKILL');
  await until(() => fetch(site).then(() => false, () => true), '함께 끝남');
});

test('큰 파일은 나눠 올리고, 끊기면 받은 데부터 이어 감', async () => {
  const body = randomBytes(300000), at = async id => (await owner.ok('GET', `/api/parts/${id}`)).at;
  const { id } = await owner.ok('POST', `/api/parts?size=${body.length}`);
  assert.equal((await owner.ok('PUT', `/api/parts/${id}?at=0`, body.subarray(0, 100000))).at, 100000);
  assert.equal((await owner.ok('PUT', `/api/parts/${id}?at=50000`, body.subarray(50000, 60000))).at, 100000); // 어긋나면 맞는 자리를 알려 줌
  await owner.fails(409, 'PUT', `/api/files?path=${f('큰 것.bin')}&part=${id}`);
  const cut = request({ host: 'localhost', port, method: 'PUT', path: `/api/parts/${id}?at=100000`, headers: { cookie: owner.cookie, 'content-length': 200000, 'user-agent': macAgent } });
  cut.on('error', () => { });
  cut.write(body.subarray(100000, 180000));
  await until(async () => await at(id) === 180000, '도중까지 받음');
  cut.destroy();
  await until(async () => (await owner.call('PUT', `/api/parts/${id}?at=180000`, body.subarray(180000))).status === 200, '이어 올림');
  assert.equal(await at(id), 300000);
  await owner.fails(400, 'PUT', `/api/parts/${id}?at=300000`, new Uint8Array(5));
  await owner.ok('PUT', `/api/files?path=${f('큰 것.bin')}&part=${id}`);
  assert.deepEqual(readFileSync(join(folder, '큰 것.bin')), body);
  await owner.fails(404, 'GET', `/api/parts/${id}`);
  await owner.fails(507, 'POST', `/api/parts?size=${1e15}`);
  await owner.ok('DELETE', `/api/files?path=${f('큰 것.bin')}`);
  for (const t of await owner.ok('GET', '/api/trash')) await owner.ok('DELETE', `/api/trash/${t.id}`);
});

test('로그인 없이는 아무것도 못 봄', async () => {
  for (const site of [here, outside]) {
    const nobody = new Person(site);
    for (const path of ['/api/state', '/api/files', '/API/files', '/api/download?path=a', '/api/nothing']) await nobody.fails(401, 'GET', path);
    await nobody.fails(401, 'PUT', '/api/files?path=x', new Uint8Array(3));
    await assert.rejects(nobody.live());
    assert.equal((await nobody.call('GET', '/')).status, 200);
  }
  await stranger.fails(403, 'POST', '/api/join', { code: 'f'.repeat(48), name: 'x' });
  await stranger.fails(403, 'POST', '/api/join', {});
});

test('친구가 중계를 거쳐 들어와 바로 대화함', async () => {
  const { url } = await owner.ok('POST', '/api/invites');
  assert.ok(url.startsWith(outside));
  const code = codeIn(url);
  await friend.fails(409, 'POST', '/api/join', { code, name: '주인' });
  await friend.call('POST', '/api/join', { code, name: '친구' }, { 'x-forwarded-proto': 'https' });
  assert.match(friend.setCookie, /secure/i);
  await friend.live();
  await friend.fails(403, 'POST', '/api/invites');
  await friend.fails(403, 'PUT', '/api/relay', { url: '' });
  assert.equal((await friend.ok('GET', '/api/state')).road, null);
  await friend.fails(403, 'PUT', '/api/cloud', { on: false });
  await owner.ok('POST', `/api/rooms/${room}/messages`, { text: '안녕 <b>친구</b>' });
  const got = await until(() => friend.events.find(e => e.type === 'message'), '친구가 받은 메시지');
  assert.equal(got.message.text, '안녕 <b>친구</b>');
  assert.equal((await friend.ok('GET', '/api/state')).rooms[0].unread, 1);
  await friend.ok('POST', `/api/rooms/${room}/read`, { n: got.message.n });
  assert.equal((await friend.ok('GET', '/api/state')).rooms[0].unread, 0);
  await friend.ok('POST', `/api/rooms/${room}/messages`, { text: '반가워' });
  await until(() => owner.events.find(e => e.message?.text === '반가워'), '주인이 받은 답');
  assert.ok((await owner.ok('GET', '/api/state')).people.every(p => p.online));
});

test('대화에 붙인 큰 파일이 중계를 거쳐도 그대로 오감', async () => {
  const bytes = randomBytes(40e6);
  const sent = await friend.ok('PUT', `/api/rooms/${room}/media?name=${f('사진 모음.bin')}&text=${f('여기요')}`, bytes);
  assert.deepEqual([sent.media.name, sent.media.size, sent.text], ['사진 모음.bin', 40e6, '여기요']);
  const back = await owner.call('GET', `/api/media/${sent.n}`);
  assert.match(back.headers.get('content-disposition'), /^attachment/);
  assert.ok(Buffer.from(await back.arrayBuffer()).equals(bytes));
  const part = await friend.call('GET', `/api/media/${sent.n}`, undefined, { range: 'bytes=5-9' });
  assert.equal(part.status, 206);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(5, 10)));
  assert.equal((await owner.ok('POST', `/api/media/${sent.n}/save`, { folder: '' })).path, '사진 모음.bin');
  assert.equal((await owner.ok('POST', `/api/media/${sent.n}/save`, { folder: '' })).path, '사진 모음 (2).bin');
  assert.ok(readFileSync(join(folder, '사진 모음.bin')).equals(bytes));
});

test('답장, 공감, 고치기, 지우기', async () => {
  const first = await owner.ok('POST', `/api/rooms/${room}/messages`, { text: '언제 볼까?' });
  const answer = await friend.ok('POST', `/api/rooms/${room}/messages`, { text: '세시', reply: first.n });
  assert.deepEqual([answer.reply.n, answer.reply.text, answer.reply.name], [first.n, '언제 볼까?', '주인']);
  await friend.fails(404, 'POST', `/api/rooms/${room}/messages`, { text: 'x', reply: 99999 });
  await owner.fails(403, 'PATCH', `/api/messages/${answer.n}`, { text: '네시' });
  await owner.fails(403, 'DELETE', `/api/messages/${answer.n}`);
  assert.equal((await friend.ok('PATCH', `/api/messages/${answer.n}`, { text: '네시' })).edited, true);
  await owner.fails(400, 'PUT', `/api/messages/${answer.n}/reaction`, { face: '<b>' });
  const liked = await owner.ok('PUT', `/api/messages/${answer.n}/reaction`, { face: '👍' });
  assert.deepEqual(Object.values(liked.reactions), ['👍']);
  await until(() => friend.events.find(e => e.type === 'change' && e.message.reactions), '공감 알림');
  assert.equal((await owner.ok('PUT', `/api/messages/${answer.n}/reaction`, { face: '👍' })).reactions, null);
  await owner.ok('DELETE', `/api/messages/${first.n}`);
  const page = await friend.ok('GET', `/api/rooms/${room}/messages`);
  assert.deepEqual(page.filter(m => [first.n, answer.n].includes(m.n)).map(m => [m.text, m.deleted]), [['', true], ['네시', false]]);
  assert.equal(page.find(m => m.n === answer.n).reply.deleted, true);
  await owner.fails(400, 'PATCH', `/api/messages/${first.n}`, { text: '되살리기' });
  assert.deepEqual((await owner.ok('GET', `/api/messages?q=${f('네시')}`)).map(m => m.n), [answer.n]);
  assert.deepEqual(await owner.ok('GET', `/api/messages?q=${f('언제')}`), []);
});

test('둘만의 대화와 단체방은 그 사람들만 봄', async () => {
  const { url } = await owner.ok('POST', '/api/invites');
  const third = new Person(outside);
  await third.ok('POST', '/api/join', { code: codeIn(url), name: '셋째' });
  await third.live();
  const { people } = await owner.ok('GET', '/api/state');
  const id = name => people.find(p => p.name === name).id;
  const direct = await owner.ok('POST', '/api/rooms', { members: [id('친구')], direct: true });
  assert.equal((await friend.ok('POST', '/api/rooms', { members: [id('주인')], direct: true })).id, direct.id);
  const secret = await owner.ok('PUT', `/api/rooms/${direct.id}/media?name=${f('비밀.txt')}`, new TextEncoder().encode('비밀 내용'));
  await until(() => friend.events.find(e => e.message?.n === secret.n), '친구에게 온 비밀');
  await sleep(200);
  assert.ok(!third.events.some(e => e.message?.n === secret.n || e.room === direct.id));
  assert.ok(!(await third.ok('GET', '/api/state')).rooms.some(r => r.id === direct.id));
  for (const [method, path, body] of [['GET', `/api/rooms/${direct.id}/messages`], ['POST', `/api/rooms/${direct.id}/messages`, { text: 'x' }], ['POST', `/api/rooms/${direct.id}/read`, { n: 1 }],
    ['GET', `/api/media/${secret.n}`], ['POST', `/api/media/${secret.n}/save`, { folder: '' }], ['PUT', `/api/messages/${secret.n}/reaction`, { face: '👍' }], ['PATCH', `/api/rooms/${direct.id}`, { name: 'x' }], ['POST', `/api/rooms/${direct.id}/leave`]])
    await third.fails(404, method, path, body);
  assert.deepEqual(await third.ok('GET', `/api/messages?q=${f('비밀')}`), []);
  assert.ok(!(await friend.ok('GET', '/api/files')).some(e => e.name.includes('비밀')));

  const group = await friend.ok('POST', '/api/rooms', { name: '여행', members: [id('주인')] });
  await third.fails(404, 'GET', `/api/rooms/${group.id}/messages`);
  await owner.ok('PATCH', `/api/rooms/${group.id}`, { name: '제주 여행', add: [id('셋째')] });
  assert.ok((await third.ok('GET', `/api/rooms/${group.id}/messages`)).some(m => m.note && m.text.includes('셋째')));
  await friend.ok('POST', `/api/rooms/${group.id}/leave`);
  await friend.fails(404, 'GET', `/api/rooms/${group.id}/messages`);
  await owner.ok('DELETE', `/api/people/${id('셋째')}`);
});

test('입력 중과 읽은 곳을 알려 줌', async () => {
  owner.events.length = 0;
  friend.socket.send(JSON.stringify({ typing: room }));
  friend.socket.send('이상한 말');
  await until(() => owner.events.find(e => e.type === 'typing' && e.room === room), '입력 중');
  const m = await owner.ok('POST', `/api/rooms/${room}/messages`, { text: '읽었어?' });
  await friend.ok('POST', `/api/rooms/${room}/read`, { n: m.n });
  const read = await until(() => owner.events.find(e => e.type === 'read'), '읽음');
  assert.equal(read.n, m.n);
  const state = await owner.ok('GET', '/api/state');
  assert.equal(state.rooms.find(r => r.id === room).reads[read.member], m.n);
});

/** 기기 하나. 같은 사람이 여러 대를 쓸 수 있음. */
class Device {
  constructor(who) { this.events = []; this.socket = new WebSocket(`${who.site.replace('http', 'ws')}/api/live`, { headers: { cookie: who.cookie, 'user-agent': macAgent } }); this.socket.onmessage = e => { if (typeof e.data === 'string') this.events.push(JSON.parse(e.data)); }; this.closed = new Promise(done => { this.socket.onclose = done; }); this.ready = new Promise((done, fail) => { this.socket.onopen = () => done(this); this.socket.onerror = fail; }); }
  say(what) { this.socket.send(typeof what === 'string' ? what : JSON.stringify(what)); }
  /** 그런 알림을 기다렸다가 꺼냄. */
  async got(find, what) { return this.events.splice(await until(() => { const i = this.events.findIndex(find); return i >= 0 && [i]; }, what), 1)[0]; }
  voice(key) { return this.got(e => e.type === 'voice' && key in e, `말하기 ${key}`); }
  talk(room, check, what) { return this.got(e => e.type === 'talk' && e.room === room && check(e.talk), what); }
}
const plug = async who => new Device(who).ready;

test('말하기는 그 방 사람끼리만 하고, 신호는 함께 말하는 기기에만 감', async () => {
  const guests = [];
  for (const name of ['가온', '나래', '다솜']) { const p = new Person(outside); await p.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name }); p.id = (await p.ok('GET', '/api/state')).me.id; guests.push(p); }
  const [ga, na, da] = guests, trip = (await ga.ok('POST', '/api/rooms', { name: '게임', members: [na.id] })).id;
  const [a, a2, b, c] = [await plug(ga), await plug(ga), await plug(na), await plug(da)];
  c.say({ voice: 'join', room: trip });
  assert.equal((await c.voice('no')).no, '없는 대화방입니다.');
  a.say({ voice: 'join', room: trip });
  const mine = await a.voice('you');
  assert.deepEqual(mine.others, []);
  const seen = await b.talk(trip, t => t?.who.length === 1, '나래가 봄');
  assert.deepEqual([seen.talk.who[0].member, seen.talk.ring], [ga.id, null]); // 단체방에서는 벨이 울리지 않음
  assert.equal((await na.ok('GET', '/api/state')).talks[trip].who.length, 1);
  assert.deepEqual((await da.ok('GET', '/api/state')).talks, {});

  // 들어오지 않은 기기는 신호를 보내지 못하고, 밖의 사람에게도 가지 않음
  b.say({ voice: 'signal', to: mine.you, data: { x: 'not in' } });
  b.say({ voice: 'join', room: trip });
  const other = await b.voice('you');
  assert.deepEqual(other.others, [mine.you]);
  await a.talk(trip, t => t.who.length === 2, '둘이 됨');
  c.say({ voice: 'signal', to: mine.you, data: { x: 'stranger' } });
  b.say({ voice: 'signal', to: mine.you, from: 'fake', member: ga.id, data: { sdp: 'v=0 '.repeat(5000) } }); // 여러 조각으로 옴
  const signal = await a.voice('from');
  assert.equal(signal.from, other.you); // 보낸 기기는 화면이 적은 것이 아니라 연결로 앎
  assert.equal(signal.data.sdp.length, 20000);
  assert.ok(!('member' in signal));

  // 바로 이어지지 않으면 소리가 모아를 거침. 함께 말하는 기기에만 가고, 보낸 기기가 앞에 적힘
  const pack = (to, size = 640) => Buffer.concat([Buffer.from(to), Buffer.alloc(size, 7)]);
  const sounds = d => { const got = []; d.socket.binaryType = 'arraybuffer'; d.socket.addEventListener('message', e => { if (typeof e.data !== 'string') got.push(Buffer.from(e.data)); }); return got; };
  const [toA, toA2, toC] = [sounds(a), sounds(a2), sounds(c)];
  c.socket.send(pack(mine.you));
  b.socket.send(pack(mine.you, 5000));
  b.socket.send(pack('x'.repeat(32)));
  b.socket.send(pack(mine.you));
  await until(() => toA.length, '모아를 거친 소리');
  await sleep(100);
  assert.deepEqual([toA.length, toA2.length, toC.length], [1, 0, 0]);
  assert.deepEqual(toA[0], pack(other.you));

  // 모르는 말과 잘못된 말은 버리고 연결은 그대로
  for (const bad of ['이상한 말', '[]', '3', 'null', '{"voice":7}', '{"voice":"rob"}', '{"voice":"signal"}', '{"voice":"signal","to":3,"data":[]}', '{"voice":"join","room":{}}', '{"typing":4}', '{"other":1}']) b.say(bad);
  b.socket.send(new Uint8Array([1, 2, 3]));
  b.say({ voice: 'state', muted: true });
  await a.talk(trip, t => t.who.find(w => w.id === other.you)?.muted, '소리 끔');
  await sleep(150);
  assert.ok(![a, a2, c].some(d => d.events.some(e => e.type === 'voice' && 'from' in e)));
  assert.ok(!c.events.some(e => e.type === 'talk'));

  // 같은 사람이 다른 기기로 들어오면 자리를 넘겨받음
  a2.say({ voice: 'join', room: trip });
  assert.match((await a.voice('off')).off, /다른 기기/);
  assert.deepEqual((await a2.voice('you')).others, [other.you]);
  await b.talk(trip, t => t.who.length === 2 && !t.who.some(w => w.id === mine.you), '자리 넘김');

  // 너무 긴 말은 그 연결만 끊고, 잠깐 기다렸다가 말하는 사람에서 뺌
  b.say({ voice: 'signal', to: 'x', data: { x: 'x'.repeat(70_000) } });
  await b.closed;
  assert.equal((await ga.ok('GET', '/api/state')).talks[trip].who.length, 2); // 잠깐 끊긴 것일 수 있음
  await a2.talk(trip, t => t?.who.length === 1, '끊긴 사람을 뺌');

  // 방에서 나가거나 내보내지면 바로 빠짐
  const n2 = await plug(na);
  n2.say({ voice: 'join', room: trip });
  await a2.talk(trip, t => t?.who.length === 2, '다시 들어옴');
  await na.ok('POST', `/api/rooms/${trip}/leave`);
  await a2.talk(trip, t => t?.who.length === 1, '나간 사람을 뺌');
  await owner.ok('DELETE', `/api/people/${ga.id}`);
  const last = await plug(na);
  assert.deepEqual((await na.ok('GET', '/api/state')).talks, {});
  for (const d of [n2, c, last]) d.socket.close();
  for (const p of [na, da]) await owner.ok('DELETE', `/api/people/${p.id}`);
});

test('전화: 여러 기기에서 울리고, 먼저 받은 기기만 이어지고, 안 받으면 적어 둠', async () => {
  const ids = {}, guests = [];
  for (const name of ['라온', '마루', '바다']) { const p = new Person(outside); await p.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name }); ids[name] = p.id = (await p.ok('GET', '/api/state')).me.id; guests.push(p); }
  const [ra, ma, ba] = guests, room = (await ra.ok('POST', '/api/rooms', { members: [ma.id], direct: true })).id, also = (await ba.ok('POST', '/api/rooms', { members: [ma.id], direct: true })).id;
  const [a, m1, m2, b] = [await plug(ra), await plug(ma), await plug(ma), await plug(ba)];
  const note = async who => (await who.ok('GET', `/api/rooms/${room}/messages`)).at(-1);

  a.say({ voice: 'join', room });
  await a.voice('you');
  for (const d of [m1, m2]) assert.equal((await d.talk(room, t => t?.ring, '두 기기에서 울림')).talk.ring, ra.id);
  assert.equal((await ma.ok('GET', '/api/state')).talks[room].ring, ra.id); // 울리는 사이에 켠 기기도 앎
  m2.say({ voice: 'join', room, answer: true });
  m1.say({ voice: 'join', room, answer: true });
  const winner = await Promise.any([m1.voice('you').then(() => m1), m2.voice('you').then(() => m2)]), loser = winner === m1 ? m2 : m1;
  assert.match((await loser.voice('no')).no, /다른 기기에서 받았습니다/);
  await loser.talk(room, t => t && !t.ring && t.who.length === 2, '다른 기기는 그침');

  // 통화 중인 사람에게 걸면 바로 알려 줌
  b.say({ voice: 'join', room: also });
  assert.match((await b.voice('no')).no, /다른 사람과 말하는 중/);
  assert.equal((await ba.ok('GET', `/api/rooms/${also}/messages`)).at(-1).text, '받지 않은 전화');

  // 잠깐 끊겼다 다시 이으면 통화가 이어지고, 한 사람이 끊으면 둘 다 끝남
  a.socket.close();
  await a.closed;
  const again = await plug(ra);
  again.say({ voice: 'join', room, back: true });
  assert.equal((await again.voice('you')).others.length, 1);
  await sleep(900);
  assert.equal((await ra.ok('GET', '/api/state')).talks[room].who.length, 2);
  winner.say({ voice: 'leave' });
  await again.talk(room, t => t === null, '통화가 끝남');
  const done = await until(async () => { const n = await note(ra); return n.note && n; }, '통화한 시간');
  assert.match(done.text, /^통화 \d초$/);
  assert.equal(done.from, ra.id);
  again.say({ voice: 'join', room, back: true }); // 끝난 전화를 새로 걸지 않음
  assert.match((await again.voice('no')).no, /끊겼습니다/);

  // 거절과 받지 않음
  again.say({ voice: 'join', room });
  await m1.talk(room, t => t?.ring, '다시 울림');
  b.say({ voice: 'decline', room }); // 남의 전화는 못 끊음
  again.say({ voice: 'decline', room });
  await sleep(150);
  assert.ok((await ra.ok('GET', '/api/state')).talks[room]);
  m1.say({ voice: 'decline', room });
  assert.match((await again.voice('off')).off, /받을 수 없다/);
  assert.equal((await note(ma)).text, '받지 않은 전화');
  const began = Date.now();
  again.say({ voice: 'join', room });
  assert.match((await again.voice('off')).off, /받지 않습니다/);
  assert.ok(Date.now() - began > 1300);
  m1.say({ voice: 'join', room, answer: true });
  assert.match((await m1.voice('no')).no, /이미 끝난/);
  assert.equal((await ma.ok('GET', '/api/state')).rooms.find(r => r.id === room).unread, 0);
  for (const d of [again, m1, m2, b]) d.socket.close();
  for (const p of guests) await owner.ok('DELETE', `/api/people/${p.id}`);
});

test('여럿이 한꺼번에 써도 섞이지 않음', async () => {
  const files = Array.from({ length: 30 }, (_, i) => [`동시-${i}.bin`, randomBytes(200_000 + i)]);
  await Promise.all(files.map(([name, bytes], i) => (i % 2 ? owner : friend).ok('PUT', `/api/files?path=${f(name)}`, bytes)));
  await Promise.all(files.map(async ([name, bytes], i) => {
    const got = await (i % 2 ? friend : owner).call('GET', `/api/download?path=${f(name)}`);
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(bytes), name);
  }));
});

test('이전 버전이 남고 되돌릴 수 있음', async () => {
  const put = text => owner.ok('PUT', `/api/files?path=${f('일/계획.txt')}`, new TextEncoder().encode(text));
  const now = async () => (await owner.call('GET', `/api/download?path=${f('일/계획.txt')}`)).text();
  await put('하나'); await put('둘');
  const versions = () => owner.ok('GET', `/api/versions?path=${f('일/계획.txt')}`);
  const [first] = await versions();
  await owner.ok('POST', `/api/restore?path=${f('일/계획.txt')}&version=${first.id}`);
  assert.equal(await now(), '하나');
  assert.equal((await versions()).length, 2);
  for (let i = 0; i < 15; i++) await put(`${i}`);
  assert.equal((await versions()).length, 10);
  await owner.fails(404, 'GET', `/api/download?path=${f('일/계획.txt')}&version=${f('../../state.json')}`);
});

test('이름 바꾸기, 옮기기, 베끼기, 휴지통', async () => {
  const put = (path, text) => owner.ok('PUT', `/api/files?path=${f(path)}`, new TextEncoder().encode(text));
  const names = async path => (await friend.ok('GET', `/api/files?path=${f(path)}`)).map(e => e.name);
  await put('문서/가.txt', '1'); await put('문서/가.txt', '2');
  await friend.ok('POST', '/api/move', { from: '문서/가.txt', to: '문서/나.txt' });
  assert.equal((await owner.ok('GET', `/api/versions?path=${f('문서/나.txt')}`)).length, 1);
  await friend.ok('POST', '/api/move', { from: '문서', to: '보관' });
  assert.equal((await owner.ok('GET', `/api/versions?path=${f('보관/나.txt')}`)).length, 1);
  await owner.fails(400, 'POST', '/api/move', { from: '보관', to: '보관/안' });
  await owner.fails(409, 'POST', '/api/move', { from: '보관/나.txt', to: '일/계획.txt' });
  await owner.fails(400, 'POST', '/api/move', { from: '보관/나.txt', to: '../밖.txt' });
  await owner.fails(404, 'POST', '/api/move', { from: '', to: '보관/전부' });
  assert.equal((await owner.ok('POST', `/api/copy?path=${f('보관/나.txt')}`)).path, '보관/나 (2).txt');
  const listed = await friend.ok('GET', `/api/files?path=${f('보관')}`);
  assert.equal(listed.find(e => e.name === '나.txt').by, '주인');
  await friend.ok('DELETE', `/api/files?path=${f('보관')}`);
  assert.ok(!(await names('')).includes('보관'));
  await owner.fails(404, 'DELETE', '/api/files?path=');
  const [gone] = await owner.ok('GET', '/api/trash');
  assert.deepEqual([gone.path, gone.by, gone.folder, gone.size], ['보관', '친구', true, 2]);
  await friend.fails(400, 'GET', '/api/files?path=.moa-trash');
  await owner.ok('POST', `/api/folders?path=${f('보관')}`);
  assert.equal((await friend.ok('POST', `/api/trash/${gone.id}`)).path, '보관 (2)');
  assert.deepEqual(await names('보관 (2)'), ['나 (2).txt', '나.txt']);
  await owner.ok('DELETE', `/api/files?path=${f('보관 (2)')}`);
  const [again] = await owner.ok('GET', '/api/trash');
  await friend.fails(403, 'DELETE', `/api/trash/${again.id}`);
  await owner.fails(404, 'DELETE', `/api/trash/${f('../../data')}`);
  await owner.ok('DELETE', `/api/trash/${again.id}`);
  assert.deepEqual(await owner.ok('GET', '/api/trash'), []);
});

test('찾기, 최근 파일, 묶어 받기', async () => {
  await owner.ok('PUT', `/api/files?path=${f('깊은/곳/제주도 사진.png')}`, new Uint8Array(9));
  assert.deepEqual((await friend.ok('GET', `/api/search?q=${f('제주')}`)).map(e => e.path), ['깊은/곳/제주도 사진.png']);
  assert.equal((await friend.ok('GET', '/api/recent'))[0].name, '제주도 사진.png');
  assert.deepEqual((await friend.ok('GET', '/api/recent?pictures=true')).map(e => e.name), ['제주도 사진.png']);
  const zip = await friend.call('GET', `/api/zip?path=${f('깊은')}&path=${f('일/계획.txt')}`);
  assert.equal(zip.status, 200);
  writeFileSync(join(base, 'a.zip'), Buffer.from(await zip.arrayBuffer()));
  const inside = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print("|".join(sorted(z.namelist())))', join(base, 'a.zip')], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }).trim();
  assert.equal(inside.normalize(), '계획.txt|깊은/곳/제주도 사진.png');
  // 다른 폴더의 같은 이름, 아주 옛날 파일
  mkdirSync(join(folder, '묶음 가')); mkdirSync(join(folder, '묶음 나'));
  writeFileSync(join(folder, '묶음 가/같은 이름.txt'), '하나'); writeFileSync(join(folder, '묶음 나/같은 이름.txt'), '둘'); utimesSync(join(folder, '묶음 나/같은 이름.txt'), 0, 0);
  const twins = await friend.call('GET', `/api/zip?path=${f('묶음 가/같은 이름.txt')}&path=${f('묶음 나/같은 이름.txt')}`);
  writeFileSync(join(base, 'b.zip'), Buffer.from(await twins.arrayBuffer()));
  assert.equal(execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print("|".join(n+"="+z.read(n).decode() for n in sorted(z.namelist())))', join(base, 'b.zip')], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }).trim().normalize(), '같은 이름 (2).txt=둘|같은 이름.txt=하나');
  rmSync(join(folder, '묶음 가'), { recursive: true }); rmSync(join(folder, '묶음 나'), { recursive: true });
  await friend.fails(404, 'GET', `/api/zip?path=${f('없는 것')}`);
  assert.ok((await owner.ok('GET', '/api/space')).used > 40e6);
});

test('폴더 밖은 못 봄', async () => {
  writeFileSync(join(base, 'secret.txt'), 'secret');
  symlinkSync(join(base, 'secret.txt'), join(folder, 'link.txt'));
  symlinkSync(base, join(folder, 'linkdir'));
  for (const path of ['../secret.txt', '/../secret.txt', '일/../../secret.txt', '..\\secret.txt', 'link.txt', 'linkdir/secret.txt', join(base, 'secret.txt'), '.hidden', 'a\0b'])
    for (const person of [owner, friend]) {
      const r = await person.call('GET', `/api/download?path=${f(path)}`);
      // 절대 경로는 공유 폴더 안쪽 경로로 읽히므로, 상태가 아니라 바깥 내용이 나오는지를 봄.
      assert.ok([400, 404].includes(r.status) || path.startsWith(base), `${path}: ${r.status}`);
      assert.ok(!(await r.text()).includes('secret'), path);
      const w = await person.call('PUT', `/api/files?path=${f(path)}`, new Uint8Array(1));
      assert.ok([400, 404, 200].includes(w.status), `${path}: ${w.status}`);
    }
  assert.equal(readFileSync(join(base, 'secret.txt'), 'utf8'), 'secret');
  assert.ok(!(await owner.ok('GET', '/api/files')).some(e => e.name.startsWith('link')));
  await owner.fails(404, 'POST', `/api/rooms/${room}/messages`, { file: 'link.txt' });
});

test('다른 사이트가 대신 보낸 요청은 막음', async () => {
  for (const [person, site] of [[owner, here], [friend, outside]]) {
    await person.fails(403, 'POST', '/api/rooms', { name: '몰래' }, { origin: 'https://evil.example' });
    await person.fails(403, 'POST', '/api/rooms', { name: '몰래' }, { origin: 'null' });
    await person.ok('POST', '/api/rooms', { name: `방 ${site}` }, { origin: site });
    await assert.rejects(new Promise((done, fail) => {
      const s = new WebSocket(`${site.replace('http', 'ws')}/api/live`, { headers: { cookie: person.cookie, origin: 'https://evil.example', 'user-agent': macAgent } });
      s.onopen = done; s.onerror = () => fail(new Error('refused'));
    }));
  }
});

test('올린 웹 페이지는 열리지 않고 내려받아짐', async () => {
  await friend.ok('PUT', '/api/files?path=a.html', new TextEncoder().encode('<script>alert(1)</script>'));
  await friend.ok('PUT', '/api/files?path=a.svg', new TextEncoder().encode('<svg onload="alert(1)"/>'));
  for (const name of ['a.html', 'a.svg']) {
    const r = await owner.call('GET', `/api/download?path=${name}&show=true`);
    assert.match(r.headers.get('content-disposition'), /^attachment/);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('주소로 보낸 파일은 들어오지 않아도 그 파일 하나만 받음', async () => {
  const bytes = text => new TextEncoder().encode(text), up = (who, path, body) => who.ok('PUT', `/api/files?path=${f(path)}`, typeof body === 'string' ? bytes(body) : body);
  const send = async (who, path, days = 7) => (await who.ok('POST', '/api/links', { path, days })).url, open = url => fetch(url, { redirect: 'manual' });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await up(friend, '주소/계약 <b>&.txt', '계약 내용'); await up(friend, '주소/쪽.html', '<script>alert(1)</script>'); await up(friend, '주소/그림.svg', '<svg onload="alert(1)"/>'); await up(friend, '주소/점.png', png); await up(friend, '주소/비밀.txt', '남이 보면 안 됨');
  const url = await send(friend, '/주소//계약 <b>&.txt'), code = url.split('/f/')[1];
  assert.match(url, new RegExp(`^${outside}/f/[\\w-]{24}$`));
  const page = await open(url), text = await page.text();
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(page.headers.get('content-security-policy'), /^default-src 'none'; style-src 'self'; img-src 'self'/);
  assert.match(page.headers.get('x-robots-tag'), /noindex/);
  assert.equal(page.headers.get('set-cookie'), null);
  assert.ok(text.includes('계약 &lt;b&gt;&amp;.txt') && text.includes('친구 님이 보낸') && text.includes('13B') && !text.includes('<b>') && !/<script|주소\//.test(text), text);
  const got = await open(`${url}/file`);
  assert.equal(await got.text(), '계약 내용');
  assert.match(got.headers.get('content-disposition'), /^attachment/);
  assert.equal(got.headers.get('content-type'), 'application/octet-stream');
  assert.equal((await fetch(`${url}/file`, { headers: { range: 'bytes=0-2' } })).status, 206);

  // 그림만 화면에 보이고, 웹 쪽과 svg는 내려받기만 됨
  const pic = await send(friend, '주소/점.png');
  assert.ok((await (await open(pic)).text()).includes('/see"'));
  assert.equal((await open(`${pic}/see`)).headers.get('content-type'), 'image/png');
  for (const path of ['주소/쪽.html', '주소/그림.svg']) {
    const bad = await send(friend, path), r = await open(`${bad}/file`);
    assert.match(r.headers.get('content-disposition'), /^attachment/);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await open(`${bad}/see`)).status, 404);
    assert.ok(!(await (await open(bad)).text()).includes('/see"'));
  }

  // 코드가 조금이라도 다르거나 다른 길로 새려 하면 모두 똑같은 화면
  const none = await (await open(`${outside}/f/nothing`)).text();
  assert.match(none, /받을 수 없는 주소/);
  const raw = (path, method = 'GET') => new Promise((done, fail) => request({ host: 'localhost', port: relayPort, path, method, headers: { 'user-agent': macAgent } }, r => { let all = ''; r.on('data', d => { all += d; }); r.on('end', () => done([r.statusCode, all])); }).on('error', fail).end());
  const flip = code.at(-1) === 'A' ? 'B' : 'A';
  for (const path of ['/f', '/f/', `/f/${code.slice(0, -1)}`, `/f/${code.slice(0, -1)}${flip}`, `/f/${code}${flip}`, `/f/${code}/see`, `/f/${code}/other`, `/f/${code}/file/x`, `/f/${code}/..%2f..%2fapi%2fstate`, `/f/${code}%2ffile`, `/f/${code}/%2e%2e%2f비밀.txt`.replace('비밀', f('비밀')), '/f/*', '/f/%25', '/f/..%5c..%5cstate.json'])
    assert.deepEqual(await raw(path).then(([status, body]) => [status, body === none]), [404, true], path);
  assert.equal((await raw(`/f/${code}`, 'POST'))[0], 404);
  assert.equal((await raw(`/f/${code}`, 'DELETE'))[0], 404);
  for (const path of [`/f/${code}/../../api/state`, `/f/${code}/file/../../../api/files`, `/f/../api/links`]) assert.equal((await raw(path))[0], 401, path);
  assert.equal((await raw(`/f/${code}/file?path=${f('주소/비밀.txt')}&show=true&code=x`))[1], '계약 내용');
  for (const path of ['/api/links', '/api/files', `/api/thumb?path=x`, `/api/paper?path=x`, '/api/search/inside?q=xx']) await new Person(outside).fails(401, 'GET', path);
  await new Person(outside).fails(401, 'POST', '/api/links', { path: '주소/비밀.txt', days: 1 });
  await new Person(outside).fails(401, 'DELETE', `/api/links/${code}`);

  // 디스크에는 코드가 없고 해시만 있음
  const kept = readFileSync(join(data, 'links.json'), 'utf8');
  assert.ok(!kept.includes(code) && kept.includes('계약'));
  assert.ok(!JSON.stringify(await friend.ok('GET', '/api/links')).includes(code));
  assert.ok(!app.output.includes(code));

  for (const [status, body] of [[400, { path: '../data/state.json', days: 1 }], [400, { path: '주소/../../data/state.json', days: 1 }], [400, { path: '.moa-trash', days: 1 }], [404, { path: '주소', days: 1 }], [404, { path: '', days: 1 }], [404, { path: '없음', days: 1 }], [400, { path: '주소/비밀.txt', days: 3 }], [400, { path: '주소/비밀.txt' }], [404, { id: 'none' }]])
    await friend.fails(status, 'POST', '/api/links', body);
  symlinkSync(join(data, 'state.json'), join(folder, 'state-link.txt'));
  await friend.fails(404, 'POST', '/api/links', { path: 'state-link.txt', days: 1 });
  rmSync(join(folder, 'state-link.txt'));
  for (const l of await friend.ok('GET', '/api/links')) await friend.ok('DELETE', `/api/links/${l.id}`);
  assert.equal((await open(url)).status, 404);
});

test('보낸 주소는 파일을 따라가고, 지우면 멈추고, 되살아나지 않음', async () => {
  const put = (path, text) => owner.ok('PUT', `/api/files?path=${f(path)}`, new TextEncoder().encode(text)), open = async url => { const r = await fetch(`${url}/file`); return r.status === 200 ? await r.text() : r.status; };
  const send = async path => (await owner.ok('POST', '/api/links', { path, days: 1 })).url, move = (from, to) => owner.ok('POST', '/api/move', { from, to });
  await put('따라/글.txt', '하나');
  const url = await send('따라/글.txt');
  await move('따라/글.txt', '따라/새 글.txt');
  assert.equal(await open(url), '하나');
  assert.ok((await (await fetch(url)).text()).includes('새 글.txt'));
  await move('따라', '따라 간 폴더');
  await put('따라 간 폴더/새 글.txt', '둘');
  assert.equal(await open(url), '둘');
  assert.deepEqual((await owner.ok('GET', `/api/links?path=${f('따라 간 폴더/새 글.txt')}`)).map(l => l.path), ['따라 간 폴더/새 글.txt']);
  await put('따라/글.txt', '다른 것'); // 떠난 자리에 온 다른 파일
  assert.equal(await open(url), '둘');
  await owner.ok('DELETE', `/api/files?path=${f('따라 간 폴더')}`);
  assert.equal(await open(url), 404);
  await put('따라 간 폴더/새 글.txt', '남의 것');
  assert.equal(await open(url), 404);
  const out = await send('따라/글.txt'); // 파인더에서 지운 것도 마찬가지
  rmSync(join(folder, '따라/글.txt'));
  assert.equal(await open(out), 404);
  await until(async () => !(await owner.ok('GET', '/api/links')).length, '없어진 파일의 주소를 치움');
  await put('따라/글.txt', '남의 것');
  assert.equal(await open(out), 404);
});

test('보낸 주소 거두기, 날짜, 내보낸 사람, 바뀐 주소, 개수', async () => {
  const join_ = async name => { const p = new Person(outside); await p.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name }); return p; };
  const [sora, guest] = [await join_('소라'), await join_('손님')], send = async (who, path = '주소/비밀.txt') => (await who.ok('POST', '/api/links', { path, days: 30 })).url, status = async url => (await fetch(`${url}/file`)).status;
  const list = who => who.ok('GET', '/api/links');
  const [a, b, c] = [await send(sora), await send(sora), await send(owner)];
  assert.equal((await list(sora)).length, 2);
  assert.equal((await list(guest)).length, 0);
  const all = await list(owner);
  assert.deepEqual(all.map(l => [l.by, l.mine, l.old]), [['주인', true, false], ['소라', false, false], ['소라', false, false]]);
  await guest.fails(404, 'DELETE', `/api/links/${all[2].id}`);
  await guest.fails(404, 'POST', '/api/links', { id: all[2].id });
  await sora.fails(404, 'DELETE', `/api/links/${all[0].id}`);
  await owner.ok('DELETE', `/api/links/${all[2].id}`);
  assert.deepEqual([await status(a), await status(b), await status(c)], [404, 200, 200]);

  // 날이 지난 것은 멈추고, 바깥 주소가 바뀐 것은 다시 만들 수 있음
  await stop(app);
  const file = join(data, 'links.json'), [mine, hers] = JSON.parse(readFileSync(file, 'utf8')).sort((x, y) => (y.by === all[0].by) - (x.by === all[0].by) || y.at.localeCompare(x.at));
  writeFileSync(file, JSON.stringify([{ ...mine, until: new Date(Date.now() - 1000).toISOString() }, { ...hers, site: 'gone.example.com' }]));
  app = await startApp();
  await until(async () => (await owner.ok('GET', '/api/state')).cloud === 'on', '다시 이어짐');
  await Promise.all([owner.live(), friend.live()]); // 껐다 켜며 끊긴 것
  assert.equal(await status(c), 404);
  const [old, ...none] = await list(sora);
  assert.equal(none.length, 0);
  assert.equal(old.old, true);
  const again = (await sora.ok('POST', '/api/links', { id: old.id })).url;
  assert.deepEqual([await status(b), await status(again)], [404, 200]);
  assert.deepEqual((await list(sora)).map(l => l.old), [false]);

  await owner.ok('DELETE', `/api/people/${(await owner.ok('GET', '/api/state')).people.find(p => p.name === '소라').id}`);
  assert.equal(await status(again), 404);
  assert.equal((await fetch(again)).status, 404);
  await sora.fails(401, 'GET', '/api/links');
  assert.equal((await list(owner)).length, 0);

  for (let i = 0; i < 50; i++) await send(guest);
  await guest.fails(409, 'POST', '/api/links', { path: '주소/비밀.txt', days: 1 });
  await owner.ok('DELETE', `/api/people/${(await owner.ok('GET', '/api/state')).people.find(p => p.name === '손님').id}`);
});

test('문서 미리 보기와 파일 안에서 찾기', { skip: process.platform !== 'darwin' }, async () => {
  const put = (path, body) => friend.ok('PUT', `/api/files?path=${f(path)}`, typeof body === 'string' ? new TextEncoder().encode(body) : body), thumb = path => friend.call('GET', `/api/thumb?path=${f(path)}`);
  const inside = async q => (await friend.ok('GET', `/api/search/inside?q=${f(q)}`)).map(e => [e.name, e.inside]);
  writeFileSync(join(base, '글.txt'), '첫 줄 <script>alert(1)</script>\n둘째 줄에 고구마가 있다');
  execFileSync('/usr/bin/textutil', ['-convert', 'docx', '-output', join(base, '글.docx'), join(base, '글.txt')]);
  execFileSync('/usr/bin/textutil', ['-convert', 'rtf', '-output', join(base, '글.rtf'), join(base, '글.txt')]);
  await put('문서/글.docx', readFileSync(join(base, '글.docx'))); await put('문서/-o 글.rtf', readFileSync(join(base, '글.rtf')));
  await put('문서/깨짐.pptx', new Uint8Array(3000)); await put('문서/쪽.html', '<script>alert(1)</script>'); await put('문서/메모.txt', '장보기: 감자, 고구마 100% "꿀" 맛*');
  await put('문서/윈도.txt', Buffer.from('b0edb1b8b8b6', 'hex')); // 옛 방식으로 적은 "고구마"
  const broken = thumb('문서/깨짐.pptx');
  for (const path of ['문서/글.docx', '문서/-o 글.rtf', '문서/메모.txt']) {
    const r = await thumb(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await r.arrayBuffer()).subarray(1, 4).toString(), 'PNG');
  }
  assert.equal((await thumb('문서/쪽.html')).status, 204);
  for (const path of ['문서/글.docx', '문서/-o 글.rtf']) {
    assert.deepEqual(await friend.ok('GET', `/api/paper?path=${f(path)}`), { kind: 'page' }, path);
    const r = await friend.call('GET', `/api/paper?path=${f(path)}&show=true`), html = await r.text();
    assert.match(r.headers.get('content-security-policy'), /^sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:;/);
    assert.ok(html.includes('고구마가 있다') && !/<script/i.test(html), path);
  }
  for (const path of ['문서/메모.txt', '문서/쪽.html']) assert.deepEqual(await friend.ok('GET', `/api/paper?path=${f(path)}`), { kind: null });
  await friend.fails(404, 'GET', `/api/paper?path=${f('문서/쪽.html')}&show=true`);
  symlinkSync(join(data, 'state.json'), join(folder, '문서/몰래.txt'));
  for (const kind of ['thumb', 'paper']) for (const [status, path] of [[400, '../data/state.json'], [404, '/etc/hosts'], [404, '문서/몰래.txt'], [404, '문서'], [400, '.moa-trash/x.docx']]) await friend.fails(status, 'GET', `/api/${kind}?path=${f(path)}`);
  assert.ok(readdirSync(join(data, 'papers')).some(n => n.endsWith('.png')));
  assert.ok(!readdirSync(join(folder, '문서')).some(n => /\.png$|qlpreview/.test(n)));

  await put('문서/버림.txt', '고구마'); await friend.ok('DELETE', `/api/files?path=${f('문서/버림.txt')}`);
  assert.deepEqual(await inside('고구마'), [['메모.txt', true], ['윈도.txt', true]]);
  assert.deepEqual(await inside('"꿀" 맛*'), [['메모.txt', true]]);
  for (const q of ['고', '', '"*"cd || kMDItemFSName == "*', '\\', "' -name x", '-live']) assert.deepEqual(await inside(q), [], q);
  assert.equal((await broken).status, 204);
  assert.equal(readdirSync(join(data, 'papers'), { withFileTypes: true }).filter(e => e.isDirectory()).length, 0);
});

test('Finder에서 넣은 파일도 바로 알림', async () => {
  await sleep(600);
  friend.events.length = 0;
  writeFileSync(join(folder, '새 파일.txt'), 'x');
  await until(() => friend.events.some(e => e.type === 'files'), '파일 알림');
  assert.ok((await friend.ok('GET', '/api/files')).some(e => e.name === '새 파일.txt'));
});

test('열쇠 없이는 중계에 Mac인 척 못 함', async () => {
  for (const headers of [{}, { authorization: 'Bearer wrong' }])
    for (const path of ['/_moa/connect', '/_moa/data/abc'])
      await assert.rejects(new Promise((done, fail) => {
        const s = new WebSocket(outside.replace('http', 'ws') + path, { headers });
        s.onopen = done; s.onerror = () => fail(new Error('refused'));
      }));
});

test('껐다 켜도 대화와 로그인이 남고, 꺼진 동안 중계가 알려 줌', async () => {
  const before = await owner.ok('GET', `/api/rooms/${room}/messages`);
  const began = Date.now();
  await stop(app);
  assert.ok(Date.now() - began < 5000, `끄는 데 ${Date.now() - began}ms`);
  await friend.fails(503, 'GET', '/');
  app = await startApp();
  assert.deepEqual(await friend.ok('GET', `/api/rooms/${room}/messages`), before);
  assert.equal(readdirSync(join(folder, '.moa-uploads')).length, 0);
  const again = new Person(here); // 주인이 다른 브라우저에서 새 주소로
  assert.deepEqual(await again.ok('POST', '/api/join', { code: codeIn(app.output), name: '' }), { needName: false });
  assert.equal((await again.ok('GET', '/api/state')).me.name, '주인');
});

test('중계가 껐다 켜져도 다시 붙고, 끊긴 까닭을 맞게 알려 줌', async () => {
  const from = app.output.length, gone = new Promise(done => relay.on('exit', done));
  relay.kill('SIGKILL'); // 인사 없이 끊김
  await gone;
  await until(() => app.output.slice(from).includes('다시 시도합니다'), '끊긴 것을 앎');
  assert.match(app.output.slice(from), /중계 서버에 닿지 않습니다/);
  assert.doesNotMatch(app.output.slice(from), /제대로 답하지/); // 서버가 답을 잘못한 것이 아님
  await start(['relay', '--port', relayPort], /중계가/);
  await until(async () => (await friend.call('GET', '/api/state')).status === 200, '중계 다시 연결');
});

test('중계 서버가 이상하게 답하거나 열쇠가 다르면 그 까닭을 알려 줌', async () => {
  const broken = createServer((_, answer) => answer.writeHead(500).end());
  broken.on('upgrade', (_, line) => line.end('HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'));
  await new Promise(done => broken.listen(0, 'localhost', done));
  const why = async () => (await owner.ok('GET', '/api/state')).road.problem ?? '';
  await owner.ok('PUT', '/api/relay', { url: `http://localhost:${broken.address().port}`, key: env.MOA_RELAY_KEY });
  await until(async () => (await why()).includes('제대로 답하지 않습니다'), '이상한 답');
  await owner.ok('PUT', '/api/relay', { url: outside, key: 'x'.repeat(32) });
  await until(async () => (await why()).includes('열쇠가 중계 서버의 것과 다릅니다'), '다른 열쇠');
  await owner.ok('PUT', '/api/relay', { url: outside, key: env.MOA_RELAY_KEY });
  await until(async () => (await friend.call('GET', '/api/state')).status === 200, '제자리로');
  broken.close();
});

test('내보내면 바로 끊기고 다시 못 들어옴', async () => {
  await friend.live();
  const closed = new Promise(done => { friend.socket.onclose = done; });
  const { people } = await owner.ok('GET', '/api/state');
  await friend.fails(403, 'DELETE', `/api/people/${people.find(p => p.owner).id}`);
  await friend.fails(403, 'POST', '/api/invites');
  await owner.ok('DELETE', `/api/people/${people.find(p => p.name === '친구').id}`);
  await closed;
  await friend.fails(401, 'GET', '/api/state');
});

test('같은 사람이 다른 기기로 들어옴', async () => {
  const me = (await owner.ok('GET', '/api/state')).people.find(p => p.owner);
  const phone = new Person(outside), before = (await owner.ok('GET', '/api/state')).people.length;
  const { url } = await owner.ok('POST', `/api/invites?member=${me.id}`);
  assert.equal((await owner.ok('GET', '/api/state')).invites.at(-1).member, me.id);
  assert.deepEqual(await phone.ok('POST', '/api/join', { code: codeIn(url) }), { needName: false });
  const seen = await phone.ok('GET', '/api/state');
  assert.equal(seen.me.id, me.id);
  assert.equal(seen.people.length, before);
  await owner.fails(404, 'POST', '/api/invites?member=nobody');
});

test('잘못 켜면 까닭을 알려 줌', async () => {
  for (const [args, why] of [[['--port', '99999'], /포트/], [['--what'], /모르는/], [['--port', port, '--folder', join(base, 'f2'), '--data', join(base, 'd2'), '--no-open'], /이미 쓰고/], [['--folder', base, '--data', join(base, 'x')], /서로 다른/]])
    await assert.rejects(start(args, /절대 안 나옴/), error => why.test(error.message) && /exit [12]/.test(error.message));
});

test('같은 자료로 하나 더 켜지지 않고, 받던 것도 안 지워짐', async () => {
  const slow = randomBytes(8e6);
  let feed;
  const body = new ReadableStream({ start(c) { feed = c; c.enqueue(slow.subarray(0, 4e6)); } });
  const going = fetch(`${here}/api/files?path=slow.bin`, { method: 'PUT', body, duplex: 'half', headers: { cookie: owner.cookie } });
  await until(() => readdirSync(join(folder, '.moa-uploads')).length === 1, '올리는 중');
  await assert.rejects(start(['--port', await freePort(), '--folder', folder, '--data', data, '--no-open'], /절대 안 나옴/), e => /이미 켜져/.test(e.message));
  feed.enqueue(slow.subarray(4e6)); feed.close();
  assert.equal((await going).status, 200);
  assert.ok(readFileSync(join(folder, 'slow.bin')).equals(slow));
});

test('들어오지 않은 사람이 큰 것을 보내지 못함', async () => {
  assert.ok([413, 'closed'].includes(await stranger.call('POST', '/api/join', { code: 'a'.repeat(2e6) }).then(r => r.status, () => 'closed')));
});

test('다른 Mac이 같은 열쇠로 자리를 빼앗지 못함', async () => {
  const headers = { authorization: `Bearer ${env.MOA_RELAY_KEY}`, 'x-moa-mac': 'other' };
  await assert.rejects(new Promise((done, fail) => { const s = new WebSocket(`${outside.replace('http', 'ws')}/_moa/connect`, { headers }); s.onopen = done; s.onerror = () => fail(new Error('refused')); }));
  assert.equal((await owner.ok('GET', '/api/state')).cloud, 'on');
});
