// 화면 시험: 진짜 브라우저로 모아를 열어, 길이 나쁠 때와 방을 옮길 때를 봄.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { noChrome, openChrome, pretendRoad } from './chrome.mjs';
import { Person, codeIn, f, here, port, startApp, until } from './kit.mjs';

const skip = noChrome, app = await startApp(/함께 쓸 폴더/), owner = new Person(here);
await owner.ok('POST', '/api/join', { code: codeIn(app.output), name: '주인', email: 'owner@example.com' });
await until(async () => (await owner.ok('GET', '/api/state')).cloud === 'on', '클라우드');
const all = (await owner.ok('GET', '/api/state')).rooms[0].id, other = (await owner.ok('POST', '/api/rooms', { name: '가방', members: [] })).id;
const chrome = skip ? null : await openChrome(), road = await pretendRoad(port);
after(async () => { road.close(); await chrome?.close(); });
const voices = async id => (await owner.ok('GET', `/api/rooms/${id}/messages`)).filter(m => m.media).map(m => m.media.name);

test('녹음하다 방을 옮겨 보내면 어느 방으로 가는지 묻고, 그만두면 이어서 녹음함', { skip }, async () => {
  const page = await chrome.page(here, owner.cookie);
  await page.run(`await openRoom('${all}'); await takeVoice();`);
  await page.until("taking && Date.now() - taking.at > 1200", '녹음');
  await page.run(`await openRoom('${other}'); document.querySelector('#taking .send').click();`);
  assert.match(await page.until("document.querySelector('dialog.sheet')?.textContent", '묻는 창'), /모두/);
  assert.deepEqual([await voices(all), await voices(other)], [[], []]);
  await page.run("document.querySelector('dialog.sheet button[type=button]').click();");
  await page.until("taking?.recorder.state === 'recording'", '이어서 녹음함');
  await page.run("document.querySelector('#taking .send').click();");
  await page.until("document.querySelector('dialog.sheet .main')", '다시 물음');
  await page.run("document.querySelector('dialog.sheet .main').click();");
  await until(async () => (await voices(all)).length === 1, '보냄');
  assert.deepEqual(await voices(other), []);
});

test('방을 옮기지 않았으면 묻지 않고 보냄', { skip }, async () => {
  const page = await chrome.page(here, owner.cookie);
  await page.run(`await openRoom('${other}'); await takeVoice();`);
  await page.until("taking && Date.now() - taking.at > 1200", '녹음');
  await page.run("document.querySelector('#taking .send').click();");
  await until(async () => (await voices(other)).length === 1, '보냄');
});

test('연결이 소리 없이 죽어도 알아채고 다시 이어 그사이 글을 받음', { skip }, async () => {
  const page = await chrome.page(road.url, owner.cookie);
  await page.run(`await openRoom('${all}');`);
  await page.until('beats', '살아 있다는 말');
  // 오래 조용하면 저절로
  await page.run('window.was = socket; quietLimit = 1500;');
  road.freeze();
  await owner.ok('POST', `/api/rooms/${all}/messages`, { text: '얼린 뒤 글' });
  await page.until("items.some(m => m.text === '얼린 뒤 글') && socket !== was && socket.readyState === 1", '다시 이음');
  // 화면을 다시 열면 기다리지 않고 살펴봄
  await page.until('beats', '새 연결도 살아 있음');
  await page.run('quietLimit = 1e9; window.was = socket; heardAt -= 60000;');
  road.freeze();
  await owner.ok('POST', `/api/rooms/${all}/messages`, { text: '다시 얼린 뒤 글' });
  await page.run("dispatchEvent(new Event('online'));");
  await page.until("items.some(m => m.text === '다시 얼린 뒤 글') && socket !== was && socket.readyState === 1", '다시 열 때 이음');
});

test('이어져 있던 것이 모두 소리 없이 죽어도 새로 이어 그사이 글을 받음', { skip }, async () => {
  const page = await chrome.page(road.url, owner.cookie);
  await page.run(`await openRoom('${all}');`);
  await page.until('beats', '살아 있다는 말');
  await page.run('window.was = socket; quietLimit = 1500; patience = 1000;');
  road.freezeAll();
  await owner.ok('POST', `/api/rooms/${all}/messages`, { text: '모두 얼린 뒤 글' });
  await page.until("items.some(m => m.text === '모두 얼린 뒤 글') && socket !== was && socket.readyState === 1 && $('offline').hidden", '다시 이음', 30000);
});

test('사람 화면에서 묻는 사이에 모두 소리 없이 죽어도 새로 이어 그사이 글을 받음', { skip }, async () => {
  const page = await chrome.page(road.url, owner.cookie);
  await page.run(`await openRoom('${all}'); show('people');`);
  await page.until("beats && document.querySelector('#desk .road')", '사람 화면');
  let asked = false;
  road.block = q => { if (q.url === '/api/keep' && !asked) { asked = true; road.freezeAll(); } return null; };
  try {
    await page.run('window.was = socket; quietLimit = 1500; patience = 1000; refresh().catch(() => { });');
    await until(() => asked, '묻는 사이에 얼림');
    await owner.ok('POST', `/api/rooms/${all}/messages`, { text: '묻다 얼린 뒤 글' });
    await page.until("items.some(m => m.text === '묻다 얼린 뒤 글') && socket !== was && socket.readyState === 1 && $('offline').hidden", '다시 이음', 30000);
  } finally { road.block = () => null; }
});

test('예전 아이폰에 없는 기능을 쓰지 않아, 사람 화면에서도 다시 이어짐', { skip }, async () => {
  const page = await chrome.page(here, owner.cookie);
  await page.run("delete AbortSignal.any; show('people');"); // 사파리 17.4부터 있음. 알림은 16.4부터 됨
  await page.until("beats && document.querySelector('#desk .road')", '사람 화면');
  await page.run('window.was = socket; socket.close();');
  await page.until("socket !== was && socket.readyState === 1 && missed === 0 && $('offline').hidden", '다시 이음');
});

test('다시 잇는 사이에 한 일을 안 된 것으로 알리지 않음', { skip }, async () => {
  const page = await chrome.page(here, owner.cookie);
  await page.until('beats', '이어짐');
  await page.run(`const ask = api;
    api = async (...a) => { if (a[1] === '/api/state') await new Promise((done, fail) => { setTimeout(done, 700); a[3]?.addEventListener('abort', () => fail(new Error('끊음'))); }); return ask(...a); };
    socket.close();
    await new Promise(done => setTimeout(done, 250));
    await start([], '잇는 사이 방');`);
  assert.equal(await page.run('return here().name'), '잇는 사이 방');
});

test('한 일 바로 뒤에 끊겨도, 다시 이어진 다음 이어서 끝냄', { skip }, async () => {
  const page = await chrome.page(here, owner.cookie);
  await page.until('beats', '이어짐');
  await page.run(`const ask = api;
    let end = 0;
    api = async (...a) => {
      if (a[1] === '/api/state' && !end) { end = Date.now() + 1500; socket.close(); }
      if (Date.now() < end) throw new Error('모아에 닿지 않습니다.');
      return ask(...a);
    };
    await start([], '끊긴 뒤 방');`);
  assert.equal(await page.run('return here().name'), '끊긴 뒤 방');
  assert.equal(await page.run("return $('notice').hidden"), true);
});

test('다시 이어진 바로 뒤에 또 끊겨도 저절로 이어지면 오류를 띄우지 않음', { skip }, async () => {
  const page = await chrome.page(here, owner.cookie);
  await page.until('beats', '이어짐');
  await page.run(`const ask = api, Real = WebSocket;
    let times = 0;
    api = async (...a) => { if (a[1] === '/api/state') await new Promise((done, fail) => { setTimeout(done, 900); a[3]?.addEventListener('abort', () => fail(new Error('끊음'))); }); return ask(...a); };
    WebSocket = class extends Real { constructor(...a) { super(...a); if (!times++) this.addEventListener('open', () => setTimeout(() => this.close(), 100)); else window.again = true; } };
    socket.close();`);
  await page.until("window.again && socket.readyState === 1 && missed === 0 && $('offline').hidden", '다시 이음', 20000);
  assert.equal(await page.run("return $('notice').hidden"), true);
});

for (const [status, what] of [[530, '길이 끊겼다는 대답'], [500, '모아의 거절']])
  test(`다시 이은 바로 뒤에 ${what}(${status})을 받아도 끊김 띠가 남지 않음`, { skip }, async () => {
    const page = await chrome.page(road.url, owner.cookie), text = `${status} 사이 글`;
    await page.run(`await openRoom('${all}');`);
    await page.until("beats && $('offline').hidden", '이어짐');
    // 새 웹소켓을 만든 다음 처음 묻는 상태만 거절함
    await page.run(`window.was = socket; const Real = WebSocket, ask = api;
      WebSocket = class extends Real { constructor(...a) { super(...a); window.opened = true; } };
      api = async (...a) => { if (a[1] === '/api/state' && window.opened && !window.refused) { window.refused = true; throw Object.assign(new Error('거절'), { status: ${status} }); } return ask(...a); };
      socket.close();`);
    await owner.ok('POST', `/api/rooms/${all}/messages`, { text });
    await page.until('window.refused', '묻다 거절됨');
    await page.until("socket !== was && socket.readyState === 1 && missed === 0 && $('offline').hidden", '띠가 사라짐');
    if (status === 530) await page.until(`items.some(m => m.text === '${text}')`, '빠진 글');
  });

for (const [status, body] of [[530, '<html>error 1033</html>'], [503, '{"error":"모아가 켜진 Mac과 연결되어 있지 않습니다."}']])
  test(`큰 파일을 올리다 길이 잠깐 끊겨(${status}) 도 받은 데부터 이어 올림`, { skip }, async () => {
    const page = await chrome.page(road.url, owner.cookie), asked = [];
    let end = 0;
    road.block = q => {
      if (!q.url.startsWith('/api/parts')) return null;
      asked.push(q.method);
      if (!end && /at=[1-9]/.test(q.url)) end = Date.now() + 2500;
      return Date.now() < end ? [status, body] : null;
    };
    try {
      await page.run(`await put('/api/files?path=${status}.bin', new File([new Uint8Array(60 * 2 ** 20).fill(7)], 'a.bin')).done;`);
      assert.equal(asked.includes('DELETE'), false);
      const got = Buffer.from(await (await owner.call('GET', `/api/download?path=${f(`${status}.bin`)}`)).arrayBuffer());
      assert.ok(got.length === 60 * 2 ** 20 && got.every(b => b === 7));
    } finally { road.block = () => null; }
  });

test('초대할 이메일을 이미 누가 쓰고 있으면 메일을 쓰기 전에 물음', { skip }, async () => {
  const min = new Person(here), page = await chrome.page(here, owner.cookie);
  await min.ok('POST', '/api/join', { code: codeIn((await owner.ok('POST', '/api/invites')).url), name: '민수', email: 'min@example.com' });
  const invites = async () => (await owner.ok('GET', '/api/state')).invites.length;
  await page.run("letter = (...said) => { (window.letters ??= []).push(said); }; window.sent = sendMail('min@example.com');");
  assert.match(await page.until("document.querySelector('dialog.sheet')?.textContent", '묻는 창'), /민수/);
  assert.equal(await invites(), 0);
  await page.run("document.querySelector('dialog.sheet button[type=button]').click();");
  assert.deepEqual(await page.run('return [await sent, window.letters ?? null]'), [false, null]);
  await page.run("window.sent = sendMail('min@example.com');");
  await page.until("document.querySelector('dialog.sheet .main')", '다시 물음');
  await page.run("document.querySelector('dialog.sheet .main').click();");
  assert.equal(await page.run('return await sent'), true);
  assert.match(await page.run('return letters[0][2]'), /민수 님, 아래 주소를 누르면/);
});
