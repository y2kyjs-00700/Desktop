'use strict';
// 주소 따라가기. 맥이 오래 꺼져 있으면 클라우드가 주소를 거둬 감. 모아가 지금 주소를 잠가서 공개 알림판에 적어 두므로, 닿지 않으면 그것을 보고 옮겨 감.
const mine = () => { try { return JSON.parse(localStorage.way) ?? {}; } catch { return {}; } };

/** 들어와 있는 동안 해 두는 준비. pass는 이 기기가 새 주소에서도 나임을 보이는 것. */
async function learnWay() {
  if (atHome) return;
  const pass = mine().pass ?? newPass();
  localStorage.way = JSON.stringify({ ...await api('PUT', '/api/way', { pass }), pass });
  if (!mac) await navigator.serviceWorker?.register('/sw.js'); // 맥 창에서는 모아가 화면을 늘 내줌
}

/** 알림판 한 곳에서 이 모아가 적은 쪽지를 받아 옴. 없으면 undefined. */
const noteFrom = (board, sign) => new Promise(done => {
  const socket = new WebSocket(board), end = note => { clearTimeout(late); socket.close(); done(note); }, late = setTimeout(end, 8000);
  socket.onopen = () => socket.send(JSON.stringify(['REQ', 'moa', { authors: [sign], kinds: [31878], limit: 1 }]));
  socket.onerror = () => end();
  socket.onmessage = event => {
    const [kind, , note] = JSON.parse(event.data);
    if (kind === 'EVENT') end(note); else if (kind === 'EOSE' || kind === 'CLOSED') end();
  };
});
async function nowAt() {
  const { boards = [], sign, key } = mine();
  if (!sign || !crypto.subtle) return;
  const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0)), lock = await crypto.subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['decrypt']);
  const notes = (await Promise.all(boards.map(board => noteFrom(board, sign).catch(() => { })))).filter(Boolean).sort((a, b) => b.created_at - a.created_at);
  for (const { content } of notes) {
    try {
      const all = bytes(content), url = new URL(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, lock, all.slice(12))));
      if (url.protocol === 'https:' || url.hostname === 'localhost') return url;
    } catch { } // 남이 적은 것이거나 깨진 것
  }
}

let askAt = 0, askWait = 0;
/** 새 주소가 있고 그리로 닿으면 옮겨 감. 자주 불러도 알림판에는 뜸하게만 물음. */
async function follow() {
  if (mac || Date.now() < askAt) return;
  askWait = Math.min(askWait * 2 || 15000, 3e5);
  askAt = Date.now() + askWait;
  const url = await nowAt();
  if (!url || url.origin === (roof() || location.origin)) return;
  try { if (!(await fetch(new URL('/mark.svg', url), { cache: 'no-store' })).ok) return; } catch { return; } // 거기도 아직 꺼져 있음
  if (asApp) return await moveRoof(url.origin === location.origin ? '' : url.origin);
  location.replace(`${url.origin}/#back=${mine().pass}`);
}
/** 홈 화면의 앱은 다른 주소로 넘어가면 앱이 아니게 되므로, 제자리에 있으면서 묻는 곳만 바꿈. */
async function moveRoof(at) {
  const kept = await caches.open('moa-at');
  if (at) await kept.put('/at', new Response(JSON.stringify({ at, pass: mine().pass }))); else await kept.delete('/at');
  localStorage.at = at;
  hurry();
}
addEventListener('visibilitychange', () => { if (!document.hidden) askAt = askWait = 0; });

/** 맥에 닿지 않을 때의 화면. 닿으면 저절로 들어감. */
async function waitForMac() {
  for (let was; ;) {
    if (was !== (was = navigator.onLine)) {
      if (was) door('모아 주인의 맥이 꺼져 있습니다', '꺼졌거나 잠들어 있어서 지금은 열 수 없습니다. 맥이 켜지면 이 화면이 저절로 열립니다.');
      else door('인터넷이 끊겨 있습니다', '이 기기가 인터넷에 이어지면 이 화면이 저절로 열립니다.');
      $('door-rest').hidden = false;
    }
    await follow().catch(() => { });
    await new Promise(done => setTimeout(done, 4000));
    try { return await inside(); } catch (error) { if (error.status === 401) return location.hash.startsWith('#back=') ? enter() : byMail(); }
  }
}
