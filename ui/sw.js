'use strict';
// 주인의 맥에 닿지 않을 때도 모아 화면이 열리게 하고, 모아를 닫아 둔 아이폰에 알림을 띄움. 대화와 파일은 여기에 두지 않음.
{
  const shelf = 'moa', shell = ['/', '/style.css', '/voice.css', '/board.css', '/mark.svg', '/pattern.svg', '/core.js', '/chat.js', '/files.js', '/roomfiles.js', '/papers.js', '/links.js', '/qr.js', '/people.js', '/way.js', '/voice.js', '/sound.js', '/record.js', '/moas.js', '/phone.js', '/board.js', '/main.js'];
  /** 홈 화면의 앱이 담긴 뒤 모아의 주소가 바뀌었으면 새 주소와 이 아이폰의 표(way.js가 적음). */
  const home = async () => await (await (await caches.open('moa-at')).match('/at'))?.json() ?? {};
  addEventListener('install', event => event.waitUntil(caches.open(shelf).then(kept => kept.addAll(shell)).then(() => skipWaiting())));
  addEventListener('activate', event => event.waitUntil(clients.claim()));

  /** 닿으면 늘 맥에 있는 새 화면을 씀. 주소가 바뀌었으면 옛 주소는 남의 것이 되었을 수 있으므로 묻지 않음. */
  const screen = async (request, pathname) => {
    const { at } = await home();
    if (!at) return await fetch(request);
    const got = await fetch(at + pathname, { credentials: 'omit', cache: 'no-store' });
    return got.ok ? new Response(await got.blob(), { headers: { 'Content-Type': got.headers.get('Content-Type'), 'Content-Security-Policy': got.headers.get('Content-Security-Policy') } }) : got;
  };
  /** 그림과 영상처럼 화면이 스스로 불러오는 것을 새 주소에서 받아 옴. */
  const carry = async (request, path) => {
    const { at, pass } = await home(), range = request.headers.get('Range');
    if (!at) return Response.error();
    const { body, status, headers } = await fetch(at + path, { headers: { Authorization: `Moa ${pass}`, ...range && { Range: range } }, credentials: 'omit' });
    return new Response(body, { status, headers }); // 새로 싸지 않으면 화면이 남의 주소에서 온 그림으로 보고 막음
  };
  addEventListener('fetch', event => {
    const { origin, pathname, search } = new URL(event.request.url);
    if (event.request.method !== 'GET' || origin !== location.origin) return;
    if (pathname.startsWith('/far/api/')) return event.respondWith(carry(event.request, pathname.slice(4) + search).catch(() => Response.error()));
    if (!shell.includes(pathname)) return;
    event.respondWith((async () => {
      const kept = await caches.open(shelf);
      try {
        const got = await screen(event.request, pathname);
        if (got.ok) {
          event.waitUntil(kept.put(pathname, got.clone()));
          return got;
        }
      } catch { }
      return await kept.match(pathname) ?? Response.error();
    })());
  });

  // 새 아이폰은 온 알림을 스스로 띄우고, 예전 아이폰은 여기서 띄움. 온 것은 꼭 띄워야 함(안 띄우면 아이폰이 알림을 끊음).
  addEventListener('push', event => {
    const { title, body, tag, navigate, app_badge } = event.data.json().notification;
    event.waitUntil(Promise.all([registration.showNotification(title, { body, tag, renotify: true, lang: 'ko', icon: '/icon.png', data: navigate }), navigator.setAppBadge?.(+app_badge).catch(() => { })]));
  });
  addEventListener('notificationclick', event => {
    event.notification.close();
    const url = event.notification.data;
    event.waitUntil((async () => {
      const [open] = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (!open) return clients.openWindow(url);
      open.postMessage({ room: new URL(url).hash.slice(6) });
      return open.focus();
    })());
  });
}
