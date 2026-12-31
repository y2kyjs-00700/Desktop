#!/usr/bin/env node
// 시험용 가짜 cloudflared. 표(TUNNEL_TOKEN)에 적힌 번호의 문을 열고, --url로 받은 곳에 그대로 이어 줌. 인터넷은 쓰지 않음.
import { createServer as web } from 'node:http';
import { connect, createServer } from 'node:net';
const { t: door, s: secret } = JSON.parse(Buffer.from(process.env.TUNNEL_TOKEN, 'base64').toString());
const to = Number(new URL(process.argv[process.argv.indexOf('--url') + 1]).port);
if (secret === 'gone') {
  setInterval(() => console.error('ERR Register tunnel error from server side error="Unauthorized: Tunnel not found"'), 200);
} else if (secret === 'blocked') { // 웹은 되는데 클라우드로 가는 길만 막힌 곳
  web((_, response) => response.writeHead(530).end()).listen(Number(door), 'localhost');
} else {
  // 들어온 사람이 연 주소도 기록에 적힘
  if (secret === 'noisy') setInterval(() => console.error('2026-01-01T00:00:00Z ERR Request failed error="canceled" dest="https://x/icon.png?ERR Register tunnel error Unauthorized"'), 200);
  createServer(from => {
    const into = connect(to, 'localhost');
    from.pipe(into).pipe(from);
    for (const [one, other] of [[from, into], [into, from]]) one.on('error', () => other.destroy()).on('close', () => other.destroy());
  }).listen(Number(door), 'localhost', () => console.error('INF Registered tunnel connection'));
}
process.on('SIGTERM', () => process.exit(0));
