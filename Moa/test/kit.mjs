// 시험들이 함께 쓰는 것. 임시 폴더에 자료를 두고, 가짜 클라우드와 가짜 알림판에 이음. 시험 파일마다 따로 돌아서 서로 섞이지 않음.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pretendBoard } from './board.mjs';
import { pretendCloud } from './cloud.mjs';

/** 모아는 아이폰과 맥에만 답하므로 시험도 맥에서 온 것처럼 물음. 다른 기기로 물을 때는 머리글을 따로 적음. */
export const macAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15', phoneAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
const plain = globalThis.fetch;
globalThis.fetch = (url, options = {}) => { const headers = new Headers(options.headers); if (!headers.has('user-agent')) headers.set('user-agent', macAgent); return plain(url, { ...options, headers }); };
export const dll = join(import.meta.dirname, '../bin/Release/net11.0/Moa.dll');
export const base = mkdtempSync(join(tmpdir(), 'moa-test-'));
export const folder = join(base, '모아 파일'), data = join(base, 'data');
export const cloud = await pretendCloud(), board = await pretendBoard();
export const env = { ...process.env, MOA_RELAY_KEY: randomBytes(32).toString('hex'), MOA_CLOUD: cloud.env, MOA_BOARDS: board.url, MOA_RING: '1500,600', HOME: join(base, 'home') };
mkdirSync(join(env.HOME, 'Library/Mobile Documents/com~apple~CloudDocs'), { recursive: true });
mkdirSync(join(env.HOME, 'Library/CloudStorage/GoogleDrive-hong@example.com/내 드라이브'), { recursive: true });
export const running = new Set();
export const freePort = () => new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
export const sleep = ms => new Promise(done => setTimeout(done, ms));
export const [port, relayPort] = [await freePort(), await freePort()];
export const here = `http://localhost:${port}`, outside = `http://localhost:${relayPort}`;

export function start(args, ready) {
  const child = spawn('dotnet', [dll, ...args], { env });
  running.add(child);
  child.on('exit', () => running.delete(child));
  child.output = '';
  return new Promise((done, fail) => {
    const read = chunk => { child.output += chunk; if (ready.test(child.output)) done(child); };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', code => fail(new Error(`exit ${code}: ${child.output}`)));
  });
}
export const stop = child => new Promise(done => { child.on('exit', done); child.kill('SIGINT'); });
export const startApp = (ready = /중계 서버에 연결됨/) => start(['--port', port, '--folder', folder, '--data', data, '--no-open'], ready);
after(async () => { await Promise.all([...running].map(stop)); rmSync(base, { recursive: true }); });

export async function until(check, what) {
  for (let i = 0; i < 100; i++) { const value = await check(); if (value) return value; await sleep(100); }
  assert.fail(`기다려도 안 됨: ${what}`);
}

export class Person {
  constructor(site) { this.site = site; this.events = []; }
  async call(method, path, body, headers = {}) {
    if (path === '/api/join' && body?.name && !body.email) body = { ...body, email: `p${Math.random().toString(36).slice(2)}@example.com` };
    const raw = body instanceof Uint8Array;
    const response = await fetch(this.site + path, {
      method, body: body === undefined || raw ? body : JSON.stringify(body),
      headers: { ...(this.cookie && { cookie: this.cookie }), ...(body !== undefined && !raw && { 'content-type': 'application/json' }), ...headers },
    });
    const set = response.headers.get('set-cookie');
    if (set) { this.cookie = set.split(';')[0]; this.setCookie = set; }
    return response;
  }
  async ok(...args) { const r = await this.call(...args); const text = await r.text(); assert.equal(r.status, 200, `${args[0]} ${args[1]}: ${text}`); return text ? JSON.parse(text) : null; }
  async fails(status, ...args) { const r = await this.call(...args); assert.equal(r.status, status, `${args[0]} ${args[1]}: ${await r.text()}`); }
  live() {
    this.socket = new WebSocket(`${this.site.replace('http', 'ws')}/api/live`, { headers: { cookie: this.cookie ?? '', 'user-agent': macAgent } });
    this.socket.onmessage = e => this.events.push(JSON.parse(e.data));
    return new Promise((done, fail) => { this.socket.onopen = () => done(this); this.socket.onerror = () => fail(new Error('live refused')); });
  }
}
export const codeIn = text => text.match(/#join=([0-9a-f]+)/)[1];
export const f = encodeURIComponent;
