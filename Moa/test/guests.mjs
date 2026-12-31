// 앱끼리 만나기 시험: 다른 컴퓨터의 모아로 내 모아에 들어와 쓰고, 주소가 바뀌어도 따라오는지.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Person, base, codeIn, env, freePort, here, outside, relayPort, sleep, start, startApp, stop, until } from './kit.mjs';

const relay = await start(['relay', '--port', relayPort], /중계가/), host = await startApp(/함께 쓸 폴더/), owner = new Person(here);
await owner.ok('POST', '/api/join', { code: codeIn(host.output), name: '지선', email: 'owner@example.com' });
const joinAt = async url => { await owner.ok('PUT', '/api/relay', { url, key: env.MOA_RELAY_KEY }); await until(async () => (await owner.ok('GET', '/api/state')).cloud === 'on', '이어짐'); };
await joinAt(outside);
const otherPort = await freePort(), other = invited => start(['--port', otherPort, '--folder', join(base, '다른 파일'), '--data', join(base, 'other'), '--no-open', ...invited ? ['--visit', invited] : []], invited ? /들어간 모아: \S+|들어가지 못함: .+/ : /함께 쓸 폴더/);
const placeAt = app => app.output.match(/들어간 모아: (\S+)/)?.[1], kept = () => JSON.parse(readFileSync(join(base, 'other/guests.json'), 'utf8'));
let app, guest, site;

test('초대받은 주소로 다른 모아에 들어가 대화하고 파일을 나눔', async () => {
  const { url } = await owner.ok('POST', '/api/invites'); // 편지째 붙여 넣어도 됨
  app = await other(`지선 님이 부릅니다.\n\n${url}\n\n하루 동안 쓸 수 있습니다.`);
  site = new URL(placeAt(app)).origin;
  assert.match(site, /^http:\/\/localhost:5\d{3}$/);
  assert.equal(statSync(join(base, 'other/guests.json')).mode & 0o777, 0o600);
  assert.match(await (await fetch(site)).text(), /<html data-visiting /);
  assert.doesNotMatch(await (await fetch(here)).text(), /data-visiting/);
  guest = new Person(site);
  await guest.fails(401, 'GET', '/api/state');
  await guest.ok('POST', '/api/join', { code: codeIn(placeAt(app)), name: '민수', email: 'minsu@example.com' });
  assert.match(guest.setCookie, new RegExp(`^moa-${kept()[0].id}=.*httponly`, 'i'));
  assert.doesNotMatch(guest.setCookie, /secure/i);
  const state = await guest.ok('GET', '/api/state'), all = state.rooms[0].id;
  assert.deepEqual([state.me.name, state.me.owner], ['민수', false]);
  await until(() => kept()[0].name === '지선', '주인 이름');
  await Promise.all([owner.live(), guest.live()]);
  await owner.ok('POST', `/api/rooms/${all}/messages`, { text: '게임하자' });
  await until(() => guest.events.some(e => e.message?.text === '게임하자'), '바로 옴');
  await guest.ok('POST', `/api/rooms/${all}/messages`, { text: '그래' });
  await until(() => owner.events.some(e => e.message?.text === '그래'), '바로 감');
  const big = new Uint8Array(3 << 20).map((_, i) => i * 7);
  await guest.ok('PUT', `/api/files?path=${encodeURIComponent('지도 1.bin')}`, big);
  const got = await owner.call('GET', `/api/download?path=${encodeURIComponent('지도 1.bin')}`);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), big);
  const some = await guest.call('GET', `/api/download?path=${encodeURIComponent('지도 1.bin')}`, undefined, { range: 'bytes=100-199' });
  assert.deepEqual([some.status, new Uint8Array(await some.arrayBuffer()).length], [206, 100]);
});

test('앱끼리 말하기: 부르는 것과 모아를 거친 소리가 오감', async () => {
  const id = (await guest.ok('GET', '/api/state')).rooms[0].id, voice = (p, find) => until(() => p.events.find(e => e.type === 'voice' && find(e)), '말하기');
  const heard = [];
  for (const p of [owner, guest]) { p.socket.binaryType = 'arraybuffer'; p.socket.onmessage = e => typeof e.data === 'string' ? p.events.push(JSON.parse(e.data)) : heard.push([p, Buffer.from(e.data)]); }
  owner.socket.send(JSON.stringify({ voice: 'join', room: id }));
  const a = await voice(owner, e => e.you);
  guest.socket.send(JSON.stringify({ voice: 'join', room: id }));
  const b = await voice(guest, e => e.you);
  assert.deepEqual(b.others, [a.you]);
  guest.socket.send(JSON.stringify({ voice: 'signal', to: a.you, data: { sdp: 'x'.repeat(20000) } }));
  assert.equal((await voice(owner, e => e.from)).data.sdp.length, 20000);
  guest.socket.send(Buffer.concat([Buffer.from(a.you), Buffer.alloc(640, 9)]));
  await until(() => heard.length, '소리');
  assert.ok(heard[0][0] === owner && heard[0][1].equals(Buffer.concat([Buffer.from(b.you), Buffer.alloc(640, 9)])));
  for (const p of [owner, guest]) p.socket.close();
});

test('다른 사이트는 못 쓰고, 그쪽이 보낸 화면은 돌지 않고, 내 로그인은 그쪽에 가지 않음', async () => {
  assert.equal((await fetch(`${site}/api/state`, { method: 'POST', headers: { origin: 'https://evil.example', cookie: guest.cookie } })).status, 403);
  const seen = [], bad = createServer((q, r) => {
    seen.push(q.headers);
    if (q.url === '/api/state') return r.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"x"}');
    r.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src *", 'set-cookie': ['moa=stolen; Path=/', 'other=1'], 'x-evil': '1', location: 'https://evil.example' }).end('<script>alert(1)</script>');
  });
  await new Promise(done => bad.listen(0, 'localhost', done));
  await stop(app);
  app = await other(`http://localhost:${bad.address().port}/#join=abc123`);
  const evil = placeAt(app);
  assert.equal(new URL(evil).hash, '#join=abc123');
  assert.equal(kept().length, 2);
  const page = await fetch(new URL('/api/media/1?show=true', evil), { headers: { cookie: `moa=mine; ${guest.cookie}` } });
  assert.match(page.headers.get('content-security-policy'), /^sandbox; default-src 'none'/);
  assert.equal(page.headers.get('x-evil'), null);
  assert.deepEqual(page.headers.getSetCookie().map(c => c.split(';')[0]), [`moa-${kept()[1].id}=stolen`]);
  assert.ok(seen.every(h => h.cookie === undefined), JSON.stringify(seen));
  assert.match(await (await fetch(new URL('/', evil))).text(), /모아/); // 화면은 이 컴퓨터의 것
  bad.close(); bad.closeAllConnections();
});

test('다른 모아인 척해도 진짜가 목록에서 밀려나지 않음', async () => {
  const real = new Person(`http://localhost:${kept()[0].port}`), pass = { pass: 'b'.repeat(48) };
  real.cookie = guest.cookie;
  const way = await real.ok('PUT', '/api/way', pass);
  await until(() => kept()[0].sign === way.sign, '진짜의 서명');
  let inside = false;
  const fake = createServer((q, r) => r.writeHead(inside ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify(q.url === '/api/way' ? way : { error: 'x', people: [{ name: '지선', owner: true }] })));
  await new Promise(done => fake.listen(0, 'localhost', done));
  after(() => { fake.close(); fake.closeAllConnections(); });
  await stop(app);
  app = await other(`http://localhost:${fake.address().port}/#join=abc123`);
  inside = true;
  const before = kept(), lured = new Person(new URL(placeAt(app)).origin);
  await lured.ok('PUT', '/api/way', pass);
  await until(() => kept().at(-1).sign === way.sign, '가짜가 진짜의 서명을 댐');
  await sleep(1000);
  assert.deepEqual(kept().map(p => p.id), before.map(p => p.id));
  assert.equal((await real.ok('GET', '/api/state')).me.name, '민수');
});

test('껐다 켜도 들어가 있고, 그쪽 주소가 바뀌면 저절로 따라감', async () => {
  await stop(app);
  app = await other();
  site = `http://localhost:${kept()[0].port}`;
  guest.site = site;
  await guest.ok('PUT', '/api/way', { pass: 'a'.repeat(48) });
  await until(() => kept()[0].sign, '찾을 곳을 적어 둠');
  const next = await freePort(), second = await start(['relay', '--port', next], /중계가/);
  await joinAt(`http://localhost:${next}`);
  await stop(relay);
  await until(async () => (await guest.call('GET', '/api/state')).status === 200 && kept()[0].url.endsWith(`:${next}`), '새 주소로 옮김');
  assert.equal((await guest.ok('GET', '/api/state')).me.name, '민수');
  await stop(second);
  const away = await guest.call('GET', '/api/state');
  assert.equal(away.status, 503);
  assert.match((await away.json()).error, /지선 님의 컴퓨터에 닿지 않습니다/);
  await stop(app);
});

test('같은 모아에 새 주소로 다시 초대받으면 옛것은 치움', async () => {
  const next = await freePort(), third = await start(['relay', '--port', next], /중계가/), url = `http://localhost:${next}`, old = kept()[0].id;
  await joinAt(url);
  app = await other((await owner.ok('POST', '/api/invites')).url);
  const again = new Person(new URL(placeAt(app)).origin);
  await again.ok('POST', '/api/join', { code: codeIn(placeAt(app)), name: '민수 둘', email: 'minsu2@example.com' });
  await again.ok('PUT', '/api/way', { pass: 'c'.repeat(48) });
  await until(() => !kept().some(p => p.id === old), '알림판으로 확인하고 옛것을 치움');
  assert.ok(kept().some(p => p.url === url));
  await stop(app);
  await stop(third);
});

test('잘못된 주소는 까닭을 말해 줌', async () => {
  const [a, b] = await Promise.all(['아무 말', `http://localhost:${await freePort()}/#join=ab`].map((said, i) => start(['--port', 0 + 5400 + i, '--folder', join(base, `f${i}`), '--data', join(base, `d${i}`), '--no-open', '--visit', said], /들어가지 못함: .+/)));
  assert.match(a.output, /초대받은 주소를 그대로/);
  assert.match(b.output, /닿지 않습니다/);
  await Promise.all([stop(a), stop(b)]);
});
