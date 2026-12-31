// 시험용 가짜 클라우드. 주소를 달라고 하면 이 컴퓨터의 빈 문 번호를 줌.
import { createServer } from 'node:http';
import { createServer as listen } from 'node:net';
import { join } from 'node:path';
export const freePort = () => new Promise(done => { const s = listen().listen(0, 'localhost', () => { const { port } = s.address(); s.close(() => done(port)); }); });
export async function pretendCloud() {
  const cloud = { lent: [], busy: false };
  const server = createServer(async (request, response) => {
    if (cloud.busy) return response.writeHead(429).end('busy');
    const port = await freePort();
    cloud.lent.push(`localhost:${port}`);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ success: true, result: { id: String(port), name: 'x', hostname: `localhost:${port}`, account_tag: 'a', secret: 'c2VjcmV0' }, errors: [] }));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  server.unref();
  cloud.env = `http://127.0.0.1:${server.address().port}|${join(import.meta.dirname, 'cloud-road.mjs')}`;
  cloud.close = () => server.close();
  return cloud;
}
