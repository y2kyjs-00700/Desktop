// 시험용 가짜 알림판(노스트르). 적힌 것을 그대로 받아 두고 물으면 보여 줌.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
export async function pretendBoard() {
  const board = { notes: new Map() };
  const server = createServer((_, response) => response.writeHead(404).end());
  server.on('upgrade', (request, socket) => {
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const say = value => {
      const text = Buffer.from(JSON.stringify(value));
      socket.write(Buffer.concat([text.length < 126 ? Buffer.from([0x81, text.length]) : Buffer.from([0x81, 126, text.length >> 8, text.length & 255]), text]));
    };
    let all = Buffer.alloc(0);
    socket.on('error', () => { });
    socket.on('data', part => {
      all = Buffer.concat([all, part]);
      while (all.length >= 6) {
        const long = (all[1] & 127) === 126, length = long ? all.readUInt16BE(2) : all[1] & 127, at = long ? 4 : 2, end = at + 4 + length;
        if (all.length < end) return;
        const kind = all[0] & 15, text = all.subarray(at + 4, end).map((b, i) => b ^ all[at + i % 4]);
        all = all.subarray(end);
        if (kind === 8) return socket.end(Buffer.from([0x88, 0]));
        if (kind !== 1) continue;
        const [order, first, ask] = JSON.parse(Buffer.from(text).toString());
        if (order === 'EVENT') { board.notes.set(first.pubkey, first); say(['OK', first.id, true, '']); }
        if (order === 'REQ') { const note = board.notes.get(ask.authors[0]); if (note?.kind === ask.kinds[0]) say(['EVENT', first, note]); say(['EOSE', first]); }
      }
    });
  });
  await new Promise(done => server.listen(0, 'localhost', done));
  server.unref();
  board.url = `ws://localhost:${server.address().port}`;
  board.close = () => { server.close(); server.closeAllConnections(); };
  return board;
}
