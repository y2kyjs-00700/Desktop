// 아이폰과 맥에서만 도는지, 닫아 둔 아이폰에 알림이 가는지, 홈 화면의 앱이 주소가 바뀌어도 그대로 쓰이는지.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Person, codeIn, data, env, f, here, macAgent, outside, phoneAgent, relayPort, sleep, start, startApp, until } from './kit.mjs';

// 애플인 척하는 곳. 받은 것을 아이폰처럼 풀어 봄.
const rang = [];
let answer = 201;
const apple = createServer((q, r) => { const parts = []; q.on('data', p => parts.push(p)).on('end', () => { rang.push({ url: q.url, headers: q.headers, body: Buffer.concat(parts) }); r.writeHead(answer).end(); }); });
await new Promise(done => apple.listen(0, 'localhost', done));
after(() => { apple.close(); apple.closeAllConnections(); });
const site = `http://localhost:${apple.address().port}`;
env.MOA_PUSH = `${site}/`;
const b64 = bytes => Buffer.from(bytes).toString('base64url'), raw = text => Buffer.from(text, 'base64url');
const pub = key => createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(key.subarray(1, 33)), y: b64(key.subarray(33)) } });
const mac = (key, ...parts) => { const h = createHmac('sha256', key); for (const p of parts) h.update(p); return h.digest(); };
/** RFC 8291대로 풂. */
function unlock(body, { key, open, auth }) {
  const salt = body.subarray(0, 16), theirs = body.subarray(21, 21 + body[20]), shut = body.subarray(21 + body[20]);
  const both = mac(mac(auth, diffieHellman({ privateKey: key, publicKey: pub(theirs) })), 'WebPush: info\0', open, theirs, Buffer.from([1])), root = mac(salt, both);
  const lock = createDecipheriv('aes-128-gcm', mac(root, 'Content-Encoding: aes128gcm\0', Buffer.from([1])).subarray(0, 16), mac(root, 'Content-Encoding: nonce\0', Buffer.from([1])).subarray(0, 12)).setAuthTag(shut.subarray(-16));
  const all = Buffer.concat([lock.update(shut.subarray(0, -16)), lock.final()]);
  assert.equal(all.at(-1), 2);
  return all.subarray(0, -1).toString();
}
const newPhone = path => { const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), { x, y } = publicKey.export({ format: 'jwk' }), open = Buffer.concat([Buffer.from([4]), raw(x), raw(y)]); return { key: privateKey, open, auth: randomBytes(16), path, bell: { endpoint: `${site}/${path}`, site: 'https://old.trycloudflare.com' } }; };
const hang = (who, phone, quiet = []) => who.ok('PUT', '/api/bell', { ...phone.bell, key: b64(phone.open), auth: b64(phone.auth), quiet });
const heard = phone => rang.filter(r => r.url === `/${phone.path}`).map(r => JSON.parse(unlock(r.body, phone)).notification);

await start(['relay', '--port', relayPort], /중계가/);
const app = await startApp(/함께 쓸 폴더/), owner = new Person(here), guest = new Person(outside);
await owner.ok('POST', '/api/join', { code: codeIn(app.output), name: '지선', email: 'jisun@example.com' });
await owner.ok('PUT', '/api/relay', { url: outside, key: env.MOA_RELAY_KEY });
await until(async () => (await owner.ok('GET', '/api/state')).cloud === 'on', '이어짐');
await guest.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '민수', email: 'minsu@example.com' });
const room = (await owner.ok('GET', '/api/state')).rooms[0].id, ids = Object.fromEntries((await owner.ok('GET', '/api/state')).people.map(p => [p.name, p.id]));
const say = text => owner.ok('POST', `/api/rooms/${room}/messages`, { text });
const phone = newPhone('minsu');

test('아이폰과 맥에서만 열림', async () => {
  const others = ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36', 'Mozilla/5.0 (Linux; Android 16; SM-S938N) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36', 'Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/140.0',
    'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1', 'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1) like iPhone', ''];
  for (const from of [here, outside]) {
    for (const agent of others) {
      const page = await fetch(from, { headers: { 'user-agent': agent } });
      assert.equal(page.status, 403, agent);
      assert.match(await page.text(), /아이폰이나 맥에서 열어 주세요/);
      const asked = await fetch(`${from}/api/state`, { headers: { 'user-agent': agent, cookie: guest.cookie } });
      assert.deepEqual([asked.status, (await asked.json()).error], [403, '모아는 아이폰과 맥에서만 씁니다.']);
      assert.equal((await fetch(`${from}/f/${'a'.repeat(24)}`, { headers: { 'user-agent': agent } })).status, 403);
    }
    for (const agent of [phoneAgent, macAgent]) assert.equal((await fetch(from, { headers: { 'user-agent': agent } })).status, 200);
    assert.equal((await fetch(`${from}/mark.svg`, { headers: { 'user-agent': others[0] } })).status, 200);
  }
  const live = agent => new Promise(done => { const s = new WebSocket(`${outside.replace('http', 'ws')}/api/live`, { headers: { cookie: guest.cookie, 'user-agent': agent } }); s.onopen = () => { s.close(); done(true); }; s.onerror = () => done(false); });
  assert.deepEqual([await live(phoneAgent), await live(others[1])], [true, false]);
});

test('알림을 잠그는 법이 정해진 것과 같음', () => { // RFC 8291에 실린 보기를 이 시험의 푸는 쪽이 풀 수 있는지
  const open = raw('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), jwk = { ...pub(open).export({ format: 'jwk' }), d: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94' };
  const body = raw('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  assert.equal(unlock(body, { key: { key: jwk, format: 'jwk' }, open, auth: raw('BTBZMqHH6r4Tts7J_aSIgg') }), 'When I grow up, I want to be a watermelon');
});

test('닫아 둔 아이폰에 새 메시지가 감', async () => {
  const good = { ...phone.bell, key: b64(phone.open), auth: b64(phone.auth) };
  for (const bad of [{ endpoint: 'https://evil.example/x' }, { endpoint: 'http://web.push.apple.com/x' }, { endpoint: 'https://web.push.apple.com.evil.example/x' }, { endpoint: 'https://web.push.apple.com:8443/x' }, { key: 'AAAA' }, { key: b64(Buffer.alloc(65, 4)) }, { auth: 'AAAA' }, { site: 'https://a.example/path' }, { site: 'javascript:1' }])
    await guest.fails(400, 'PUT', '/api/bell', { ...good, ...bad });
  await hang(guest, phone);
  await say('오늘 게임할 사람?');
  await until(() => rang.length === 1, '알림');
  const [note] = heard(phone);
  assert.deepEqual([note.title, note.body, note.navigate, note.app_badge], ['지선 (모두)', '오늘 게임할 사람?', `https://old.trycloudflare.com/#room=${room}`, '1']);
  assert.ok(!rang[0].body.includes('게임'));
  const { headers } = rang[0], [, token, key] = headers.authorization.match(/^vapid t=([^,]+), k=(.+)$/), [head, claims, sign] = token.split('.');
  assert.deepEqual([headers['content-encoding'], headers.ttl, headers.urgency], ['aes128gcm', '86400', 'high']);
  assert.equal(key, (await guest.ok('GET', '/api/bell')).key);
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: pub(raw(key)), dsaEncoding: 'ieee-p1363' }, raw(sign)));
  const said = JSON.parse(raw(claims));
  assert.equal(said.aud, site);
  assert.ok(said.exp - Date.now() / 1e3 < 86400 && !JSON.stringify(said).includes('jisun'));
  assert.equal(statSync(join(data, 'push.json')).mode & 0o777, 0o600);
  await guest.ok('POST', `/api/rooms/${room}/messages`, { text: '나' }); // 내가 쓴 것은 내 아이폰에 안 옴
  await say('😀'.repeat(400)); // 길면 줄이고, 글자를 반으로 자르지 않음
  await until(() => rang.length === 2, '긴 알림');
  assert.match(heard(phone)[1].body, /^(😀)+…$/u);
});

test('보고 있거나 꺼 둔 방이면 안 울리고, 앱을 지우면 그만 보냄', async () => {
  await guest.live();
  guest.socket.send('{"shown":true}'); await sleep(150);
  let had = rang.length;
  await say('보는 중'); await sleep(300);
  assert.equal(rang.length, had);
  guest.socket.send('{"shown":false}'); await sleep(150);
  await say('가려짐');
  await until(() => rang.length === had + 1, '가려진 다음');
  guest.socket.close();
  await hang(guest, phone, [room]);
  await say('조용히'); await sleep(300);
  assert.equal(rang.length, had + 1);
  await hang(guest, phone);
  answer = 410; await say('지웠나'); await until(() => rang.length === had + 2, '지운 앱'); await sleep(200);
  answer = 201; await say('이제 안 감'); await sleep(300);
  assert.equal(rang.length, had + 2);
});

test('전화가 되풀이해 울리고, 안 받으면 그렇다고 알림', async () => {
  const mine = newPhone('call'); await hang(guest, mine);
  const { id } = await owner.ok('POST', '/api/rooms', { members: [ids.민수], direct: true });
  await owner.live();
  owner.socket.send(JSON.stringify({ voice: 'join', room: id }));
  await until(() => heard(mine).some(n => n.body === '받지 않은 전화'), '안 받음');
  const all = heard(mine).map(n => n.body);
  assert.ok(all.filter(b => b === '전화가 왔습니다').length >= 3, all.join());
  assert.equal(all.at(-1), '받지 않은 전화');
  assert.ok(rang.at(-1).headers.topic === `c${id}` && heard(mine)[0].title === '지선' && heard(mine)[0].navigate.endsWith(`#room=${id}`));
  const had = rang.length;
  owner.socket.send(JSON.stringify({ voice: 'join', room: id }));
  await until(() => rang.length > had, '다시 걺');
  await guest.live(); guest.socket.send(JSON.stringify({ voice: 'join', room: id, answer: true })); await sleep(400);
  const after = rang.length; await sleep(700);
  assert.equal(rang.length, after); // 받으면 그침
  assert.notEqual(heard(mine).at(-1).body, '받지 않은 전화');
  guest.socket.close(); owner.socket.close();
});

test('들어오려는 사람이 있으면 주인의 아이폰이 울림', async () => {
  const mine = newPhone('owner'); await hang(owner, mine);
  await new Person(outside).ok('POST', '/api/knock', { email: 'minsu@example.com' });
  await until(() => heard(mine).length, '두드림');
  assert.equal(heard(mine)[0].title, '민수 님이 들어오려고 합니다');
});

test('새 소식과 공지, 내 글의 댓글이 닫아 둔 아이폰에 가고, 누르면 그 글이 열림', async () => {
  const hers = newPhone('news-owner'), his = newPhone('news-guest');
  await hang(owner, hers); await hang(guest, his);
  const { n } = await owner.ok('POST', '/api/board', { title: '토요일 모임', text: '열 시에 만나요', key: 'k1' });
  await until(() => heard(his).length === 1, '새 소식');
  assert.deepEqual([heard(his)[0].title, heard(his)[0].body, heard(his)[0].navigate], ['새 소식 · 지선', '토요일 모임', `https://old.trycloudflare.com/#room=board:${n}`]);
  assert.equal(heard(hers).length, 0); // 쓴 사람에게는 안 감
  await owner.ok('POST', '/api/board', { title: '토요일 모임', text: '열 시에 만나요', key: 'k1' }); // 대답이 끊겨 다시 올림
  await sleep(300);
  assert.equal(heard(his).length, 1);

  await guest.ok('POST', `/api/board/${n}/comments`, { text: '갈게요' });
  await until(() => heard(hers).length === 1, '내 글의 댓글');
  assert.deepEqual([heard(hers)[0].title, heard(hers)[0].body], ['민수 · 댓글', '토요일 모임: 갈게요']);
  await owner.ok('POST', `/api/board/${n}/comments`, { text: '좋아요' }); // 먼저 댓글 단 사람에게도 감
  await until(() => heard(his).length === 2, '댓글 단 사람');
  assert.equal(heard(his)[1].body, '토요일 모임: 좋아요');

  await owner.ok('PUT', `/api/board/${n}/pin`, { yes: true });
  await until(() => heard(his).length === 3, '공지');
  assert.equal(heard(his)[2].title, '공지 · 지선');
  await owner.ok('PUT', `/api/board/${n}/pin`, { yes: true }); await sleep(300); // 이미 공지면 다시 안 울림
  assert.equal(heard(his).length, 3);
});

test('홈 화면의 앱은 제 표로 들어오고, 주소가 바뀌어도 그 표로 씀', async () => {
  const pass = randomBytes(24).toString('hex'), old = 'https://old.trycloudflare.com', app = new Person(outside);
  await guest.ok('POST', '/api/device', { pass }); await guest.ok('POST', '/api/device', { pass });
  const card = async back => (await (await fetch(`${outside}/app.webmanifest${back}`)).json()).start_url;
  assert.deepEqual([await card(''), await card(`?back=${pass}`), await card('?back="},{"x')], ['/', `/#back=${pass}`, '/']);
  assert.deepEqual(await guest.ok('POST', '/api/back', { pass }), { moved: false });
  const safari = guest.cookie;
  app.cookie = safari; // 새 아이폰은 사파리의 쿠키를 베껴 줌
  assert.deepEqual(await app.ok('POST', '/api/back', { pass, own: true }), { moved: true });
  assert.notEqual(app.cookie, safari);
  await app.ok('PUT', '/api/way', { pass });
  const far = (path, options = {}) => fetch(outside + path, { ...options, headers: { origin: old, authorization: `Moa ${pass}`, 'user-agent': phoneAgent, ...options.headers } });
  const seen = await far('/api/state');
  assert.deepEqual([seen.status, seen.headers.get('access-control-allow-origin'), seen.headers.get('set-cookie'), (await seen.json()).me.name], [200, old, null, '민수']);
  assert.equal((await far(`/api/rooms/${room}/messages`, { method: 'POST', body: '{"text":"새 주소에서"}', headers: { 'content-type': 'application/json' } })).status, 200);
  assert.equal((await far(`/api/files?path=${f('아이폰 사진.jpg')}`, { method: 'PUT', body: randomBytes(5000) })).status, 200);
  const part = await far(`/api/download?path=${f('아이폰 사진.jpg')}&show=true`, { headers: { range: 'bytes=0-9' } });
  assert.deepEqual([part.status, (await part.arrayBuffer()).byteLength], [206, 10]);
  const wrong = await far('/api/state', { headers: { authorization: `Moa ${'0'.repeat(48)}`, cookie: safari } });
  assert.deepEqual([wrong.status, wrong.headers.get('access-control-allow-origin')], [401, old]);
  assert.equal((await far('/api/knock', { method: 'POST', body: '{"email":"minsu@example.com"}', headers: { 'content-type': 'application/json', authorization: 'Moa x' } })).status, 401);
  const none = await fetch(`${outside}/api/rooms/${room}/messages`, { method: 'POST', body: '{"text":"x"}', headers: { origin: old, cookie: safari, 'content-type': 'application/json' } });
  assert.deepEqual([none.status, none.headers.get('access-control-allow-origin')], [403, null]);
  assert.equal((await fetch(`${outside}/api/state`, { headers: { origin: old, cookie: safari } })).headers.get('access-control-allow-origin'), null);
  const first = await fetch(`${outside}/api/state`, { method: 'OPTIONS', headers: { origin: old, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization' } });
  assert.deepEqual([first.status, /Authorization/.test(first.headers.get('access-control-allow-headers')), first.headers.get('access-control-allow-credentials')], [204, true, null]);
  const { ticket } = await (await far('/api/ticket', { method: 'POST' })).json();
  await guest.fails(400, 'POST', '/api/ticket');
  const live = () => new Promise(done => { const s = new WebSocket(`${outside.replace('http', 'ws')}/api/live?ticket=${ticket}`, { headers: { origin: old, 'user-agent': phoneAgent } }); s.onopen = () => { s.close(); done(true); }; s.onerror = () => done(false); });
  assert.deepEqual([await live(), await live()], [true, false]); // 표는 한 번만
  await owner.ok('DELETE', `/api/people/${ids.민수}`);
  assert.equal((await far('/api/state')).status, 401);
});
