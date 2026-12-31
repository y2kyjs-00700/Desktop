'use strict';
// 아이폰: 홈 화면에 담아 앱으로 쓰기, 모아를 닫아 두어도 울리는 알림
const newPass = () => [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
/** 카카오톡 같은 다른 앱 안에서 열린 화면. 거기서는 홈 화면에 담지 못함. */
const borrowed = iphone && !asApp && (!/Safari\//.test(navigator.userAgent) || /KAKAOTALK|NAVER|Instagram|FBA[NV]|Line\//i.test(navigator.userAgent));
const manifest = back => { (document.querySelector('[rel=manifest]') ?? document.head.appendChild(el('link', { rel: 'manifest' }))).href = `/app.webmanifest${back ? `?back=${back}` : ''}`; };

/** 담길 앱은 사파리의 로그인을 물려받지 못하므로, 앱이 처음 열 주소에 제 표를 넣어 둠. */
async function packApp() {
  localStorage.app ??= newPass();
  await api('POST', '/api/device', { pass: localStorage.app });
  manifest(localStorage.app);
}
if (!iphone || asApp) manifest();

async function addHome() {
  await packApp();
  localStorage.shown = '1';
  if (borrowed) return sheet({
    title: '사파리에서 열어 주세요', ok: '내 주소 복사', no: '나중에', wide: true,
    body: [el('p', {}, '지금은 다른 앱 안에서 열려 있어서 전화와 알림이 오지 않습니다.'),
      el('ol', { className: 'steps' }, el('li', {}, '아래 단추로 내 주소를 복사합니다.'), el('li', {}, '사파리를 열고 주소 칸에 붙여 넣습니다.'), el('li', {}, '사파리에서 홈 화면에 추가합니다.')),
      el('p', {}, '이 주소로 열면 바로 나로 들어옵니다. 남에게 보내지 마세요.')],
    work: async () => { await navigator.clipboard.writeText(`${location.origin}/#back=${localStorage.app}`); notice('내 주소를 복사했습니다. 사파리에 붙여 넣어 주세요.'); },
  });
  return sheet({
    title: '홈 화면에 모아를 담으세요', no: '닫기', wide: true,
    body: [el('p', {}, '담아 두면 앱처럼 열리고, 닫아 두어도 전화와 새 메시지가 울립니다.'),
      el('ol', { className: 'steps' }, el('li', {}, '사파리의 ', el('strong', {}, '공유'), ' 단추 ', icon('share'), '를 누릅니다. 안 보이면 점 세 개 ', icon('more'), '를 먼저 누릅니다.'),
        el('li', {}, el('strong', {}, '홈 화면에 추가'), '를 누르고 ', el('strong', {}, '추가'), '를 누릅니다.'), el('li', {}, '홈 화면에 생긴 ', el('strong', {}, '모아'), '를 엽니다.'))],
  });
}

// ── 알림 ──
const canRing = asApp && 'PushManager' in window && 'Notification' in window;
const bellOn = () => canRing && Notification.permission === 'granted' && localStorage.bell === '1';
/** 이 아이폰의 벨을 모아에 알려 둠. 꺼 둔 방도 함께. */
async function hangBell() {
  const { key } = await api('GET', '/api/bell'), { pushManager } = await navigator.serviceWorker.ready;
  let bell = await pushManager.getSubscription();
  if (bell && localStorage.bellKey !== key) { await bell.unsubscribe(); bell = null; } // 다른 모아가 쓰던 것
  bell ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = bell.toJSON();
  await api('PUT', '/api/bell', { endpoint, key: keys.p256dh, auth: keys.auth, site: location.origin, quiet: [...muted] });
  Object.assign(localStorage, { bell: '1', bellKey: key });
}
/** 누른 바로 그 자리에서 물어야 아이폰이 받아 줌. */
async function ringOn() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('알림이 막혀 있습니다. 아이폰의 설정 > 알림 > 모아에서 켜 주세요.');
  await hangBell();
  if (tab === 'people') await drawPeople();
  notice('알림을 켰습니다. 모아를 닫아 두어도 울립니다.');
}
async function ringOff() {
  await api('DELETE', '/api/bell');
  localStorage.removeItem('bell');
  await (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe();
  await drawPeople();
}
const askRing = () => sheet({ title: '전화와 새 메시지를 울릴까요?', ok: '알림 켜기', no: '나중에', body: el('p', {}, '모아를 닫아 두어도 전화가 울리고 새 메시지가 뜹니다.'), work: ringOn });

/** 들어온 다음 한 번. 사파리에서는 담는 법을, 앱에서는 알림을 켤지 물음. */
function greetPhone() {
  if (!iphone) return;
  if (bellOn()) hangBell().catch(() => { });
  else if (canRing && Notification.permission === 'default' && !localStorage.shown) { localStorage.shown = '1'; safely(askRing)(); }
  else if (!asApp) { if (localStorage.shown) packApp().catch(() => { }); else safely(addHome)(); }
}
/** 사람 화면의 "이 아이폰". */
function thisPhone() {
  if (!iphone) return '';
  const shut = canRing && Notification.permission === 'denied';
  return el('section', {}, el('h2', {}, '이 아이폰'),
    el('p', {}, !asApp ? '홈 화면에 담으면 앱처럼 열리고, 닫아 두어도 전화와 새 메시지가 울립니다.' : !canRing ? '이 아이폰은 알림을 받지 못합니다. 설정 > 일반 > 소프트웨어 업데이트에서 새로 고쳐 주세요.'
      : bellOn() ? '모아를 닫아 두어도 전화와 새 메시지가 울립니다.' : shut ? '알림이 막혀 있습니다. 아이폰의 설정 > 알림 > 모아에서 켜 주세요.' : '알림이 꺼져 있어, 모아를 닫아 두면 전화가 와도 울리지 않습니다.'),
    el('div', { className: 'acts' }, !asApp ? el('button', { className: 'main', onclick: safely(addHome) }, icon('phone'), '홈 화면에 담기')
      : canRing && !shut && (bellOn() ? el('button', { onclick: safely(ringOff) }, '알림 끄기') : el('button', { className: 'main', onclick: safely(ringOn) }, '알림 켜기'))));
}
const quietChanged = () => { if (bellOn()) hangBell().catch(() => { }); };
/** 앱 그림 위의 수. */
const badge = n => { if (asApp) navigator.setAppBadge?.(n).catch(() => { }); };

/** 모아를 보고 있는 동안에는 이 아이폰에 알림을 보내지 않게 알려 줌. */
const tellShown = () => { if (iphone && socket?.readyState === 1) socket.send(JSON.stringify({ shown: !document.hidden })); };
addEventListener('visibilitychange', tellShown);
addEventListener('pagehide', () => { if (iphone && socket?.readyState === 1) socket.send('{"shown":false}'); });
navigator.serviceWorker?.addEventListener('message', event => { if (event.data?.room !== undefined && state) openFromNotice(event.data.room); });

/** 통화하는 동안 화면이 꺼지지 않게. 꺼지면 아이폰이 마이크를 끊음. */
let lit;
function holdScreen() {
  if (!iphone || !navigator.wakeLock) return;
  if (talking && !document.hidden) lit ??= navigator.wakeLock.request('screen').then(lock => { lock.onrelease = () => { lit = undefined; }; return lock; }, () => { setTimeout(() => { lit = undefined; }, 5000); });
  else if (lit) { const was = lit; lit = undefined; was.then(lock => lock?.release()); }
}

/** 앱에서 받기. 아이폰 앱에는 내려받는 자리가 없으므로, 받은 다음 어디에 둘지 고르게 함(사진, 파일, 다른 앱). */
async function saveOnPhone(url, head) {
  const said = head.headers.get('Content-Disposition') ?? '', name = decodeURIComponent(said.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ?? said.match(/filename="?([^";]+)/i)?.[1] ?? '모아 파일');
  notice(`${name} 받는 중`, null, null, false);
  const got = await reach(url);
  if (!got.ok) throw new Error('받지 못했습니다.');
  const type = { image: `image/${tail(name).replace('jpg', 'jpeg')}`, video: tail(name) === 'mov' ? 'video/quicktime' : 'video/mp4', pdf: 'application/pdf' }[kindOf(name).id] ?? 'application/octet-stream';
  const file = new File([await got.blob()], name, { type });
  $('notice').hidden = true;
  if (!navigator.canShare?.({ files: [file] })) throw new Error('이 파일은 아이폰에 저장할 수 없습니다. 맥에서 받아 주세요.');
  await sheet({ title: '다 받았습니다', ok: '저장하기', body: el('p', {}, `${name}, ${size(file.size)}. 사진이나 파일 앱에 저장하거나 다른 앱으로 보냅니다.`),
    work: () => navigator.share({ files: [file] }).catch(error => { if (error.name !== 'AbortError') throw new Error('저장하지 못했습니다. 다시 해 주세요.'); }) });
}
