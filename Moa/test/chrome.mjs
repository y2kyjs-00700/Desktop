// 화면 시험이 쓰는 브라우저. 맥에 깔린 크롬을 숨겨서 켜고, 가짜 마이크를 줌. 크롬이 없으면 화면 시험은 건너뜀.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect, createServer as createFront } from 'node:net';
import { join } from 'node:path';
import { base, freePort, macAgent, sleep } from './kit.mjs';

const program = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const noChrome = existsSync(program) ? false : '크롬이 없음';

export async function openChrome() {
  const port = await freePort();
  const child = spawn(program, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${join(base, 'chrome')}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain',
    '--disable-background-networking', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
  let found;
  for (let i = 0; i < 100 && !found; i++) { await sleep(200); found = await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.json()).catch(() => null); }
  const socket = new WebSocket(found.webSocketDebuggerUrl), waiting = new Map();
  await new Promise(done => { socket.onopen = done; });
  let count = 0;
  socket.onmessage = ({ data }) => { const { id, error, result } = JSON.parse(data), one = waiting.get(id); waiting.delete(id); error ? one?.[1](new Error(error.message)) : one?.[0](result); };
  const drop = why => { for (const [, fail] of waiting.values()) fail(new Error(why)); waiting.clear(); };
  socket.onclose = () => drop('크롬이 꺼짐');
  /** 크롬이 꺼지거나 화면이 멈추면 시험이 끝없이 기다리지 않고 실패함. */
  const ask = (method, params = {}, sessionId) => new Promise((done, fail) => {
    if (socket.readyState !== 1) return fail(new Error('크롬이 꺼짐'));
    const id = ++count, timer = setTimeout(() => { waiting.delete(id); fail(new Error(`크롬이 답하지 않음: ${method}`)); }, 60000);
    waiting.set(id, [value => { clearTimeout(timer); done(value); }, error => { clearTimeout(timer); fail(error); }]);
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return {
    /** 로그인한 채로 모아를 엶. run은 그 화면에서 코드를 돌리고 값을 돌려줌. */
    async page(site, cookie) {
      const { browserContextId } = await ask('Target.createBrowserContext'), { targetId } = await ask('Target.createTarget', { url: 'about:blank', browserContextId, width: 1200, height: 800 });
      const { sessionId } = await ask('Target.attachToTarget', { targetId, flatten: true }), tell = (method, params) => ask(method, params, sessionId);
      await tell('Emulation.setUserAgentOverride', { userAgent: macAgent });
      await tell('Emulation.setFocusEmulationEnabled', { enabled: true });
      const [name, value] = cookie.split('=');
      await tell('Network.setCookie', { name, value, url: site, httpOnly: true, sameSite: 'Strict' });
      await tell('Page.navigate', { url: `${site}/` });
      const run = async code => {
        const { exceptionDetails: bad, result } = await tell('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, userGesture: true });
        if (bad) throw new Error(bad.exception?.description ?? bad.text);
        return result.value;
      };
      const until = async (check, what, long = 10000) => {
        for (const end = Date.now() + long; Date.now() < end; await sleep(80)) try { const value = await run(`return ${check}`); if (value) return value; } catch { }
        throw new Error(`기다려도 안 됨: ${what}`);
      };
      await until("typeof state === 'object' && !!state && !!room && socket?.readyState === 1", '화면이 열림');
      return { run, until, tell };
    },
    close: () => new Promise(done => { if (child.exitCode !== null || child.signalCode) return done(); child.on('exit', done); child.kill(); }),
  };
}

/** 모아 앞에 두는 길. freeze는 이어진 웹소켓을, freezeAll은 이어진 모든 것을 끊지 않은 채 아무것도 건네지 않게 하고, block이 상태와 글을 돌려주면 그렇게 답함. */
export async function pretendRoad(port) {
  const road = { block: () => null };
  const server = createServer((q, r) => {
    const instead = road.block(q);
    if (instead) { q.resume(); return r.writeHead(instead[0], { 'content-type': instead[1].startsWith('{') ? 'application/json' : 'text/html' }).end(instead[1]); }
    const there = request({ port, host: 'localhost', path: q.url, method: q.method, headers: q.headers }, a => { r.writeHead(a.statusCode, a.rawHeaders); a.pipe(r); });
    there.on('error', () => r.destroy());
    q.pipe(there);
  });
  const lines = new Set();
  road.freeze = () => { for (const line of lines) line.frozen = true; }; // 지금 이어진 것만. 새로 잇는 것은 됨
  server.on('upgrade', (q, here, head) => {
    const line = { frozen: false }, there = connect(port, 'localhost', () => {
      there.write(`${q.method} ${q.url} HTTP/1.1\r\n${q.rawHeaders.reduce((all, v, i) => all + (i % 2 ? `${v}\r\n` : `${v}: `), '')}\r\n`);
      there.write(head);
    });
    lines.add(line);
    for (const [from, to] of [[here, there], [there, here]]) {
      from.on('data', part => { if (!line.frozen) to.write(part); });
      from.on('error', () => { });
      from.on('close', () => { lines.delete(line); if (!line.frozen) to.destroy(); });
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  // 브라우저는 이 앞문으로 들어옴. 이미 이어진 줄을 통째로 얼릴 수 있음.
  const pipes = new Set(), front = createFront(here => {
    const pipe = { frozen: false, here, there: connect(server.address().port, '127.0.0.1') };
    pipes.add(pipe);
    for (const [from, to] of [[here, pipe.there], [pipe.there, here]]) {
      from.on('data', part => { if (!pipe.frozen) to.write(part); });
      from.on('error', () => { });
      from.on('close', () => { pipes.delete(pipe); if (!pipe.frozen) to.destroy(); });
    }
  });
  road.freezeAll = () => { for (const pipe of pipes) pipe.frozen = true; };
  await new Promise(done => front.listen(0, 'localhost', done));
  road.url = `http://localhost:${front.address().port}`;
  road.close = () => { front.close(); for (const { here, there } of pipes) { here.destroy(); there.destroy(); } server.close(); server.closeAllConnections(); };
  return road;
}
