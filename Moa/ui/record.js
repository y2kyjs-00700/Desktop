'use strict';
// 음성 메시지. 글 칸이 비어 있으면 보내기 단추가 마이크로 바뀜. 보통 파일처럼 보내고, 길이는 파일 이름에 적음.
const voiceKinds = [['audio/mp4;codecs=mp4a.40.2', 'm4a'], ['audio/mp4', 'm4a'], ['audio/webm;codecs=opus', 'weba'], ['audio/ogg;codecs=opus', 'ogg']];
const voiceKind = () => window.MediaRecorder && navigator.mediaDevices ? voiceKinds.find(([type]) => MediaRecorder.isTypeSupported(type)) : undefined;
const longestVoice = 600;
/** 음성 메시지면 몇 초짜리인지, 다른 파일이면 undefined. */
function voiceLength(name) {
  const found = /^음성 (?:(\d+)분 )?(\d+)초\.(?:m4a|weba|ogg)$/.exec(name.normalize());
  return found ? (found[1] ?? 0) * 60 + +found[2] : undefined;
}
const voiceName = (seconds, tail) => `음성 ${seconds >= 60 ? `${Math.floor(seconds / 60)}분 ` : ''}${seconds % 60}초.${tail}`;

// ── 녹음 ──
let taking;
function drawSend() {
  const empty = !$('text').value.trim(), speak = empty && !editing && !!voiceKind();
  $('send').disabled = empty && !speak || $('text').disabled;
  if ($('send').dataset.speak === String(speak)) return;
  $('send').dataset.speak = speak;
  $('send').replaceChildren(icon(speak ? 'mic' : 'send'));
  $('send').title = $('send').ariaLabel = speak ? '음성 메시지' : '보내기';
}
async function takeVoice() {
  if (taking) return;
  const mine = taking = { to: room, reply: answering, parts: [], bars: [] };
  try {
    // 말하는 중이면 그 마이크를 함께 씀. 아이폰은 마이크를 두 번 열면 앞의 것이 멎음.
    const mic = talking?.mic ? talking.mic.clone() : await openMic();
    if (taking !== mine) return stopTracks(mic);
    for (const track of mic.getTracks()) track.enabled = true;
    const [type, tail] = voiceKind();
    mine.mic = mic;
    mine.tail = tail;
    mine.recorder = new MediaRecorder(mic, { mimeType: type, audioBitsPerSecond: 32000 });
    mine.recorder.ondataavailable = event => mine.parts.push(event.data);
    mine.recorder.start();
    mine.at = Date.now();
    mine.sound = new AudioContext();
    mine.ear = mine.sound.createAnalyser();
    mine.sound.createMediaStreamSource(mic).connect(mine.ear);
    mine.timer = setInterval(() => drawTaking(mine), 100);
    drawTaking(mine);
  } catch (error) { endVoice(); throw error; }
}
const tookFor = mine => Math.min(longestVoice, (Date.now() - mine.at) / 1000);
function drawTaking(mine) {
  const box = $('taking'), long = tookFor(mine), heard = new Float32Array(mine.ear.fftSize);
  if (box.hidden) {
    box.replaceChildren(el('button', { type: 'button', className: 'icon', title: '녹음 지우기', onclick: () => endVoice() }, icon('trash')), el('b', { className: 'dot' }), el('time', {}),
      el('div', { className: 'wave' }, Array.from({ length: 96 }, () => el('s'))), el('button', { type: 'button', className: 'send', title: '보내기', onclick: safely(sendVoice) }, icon('send')));
    box.hidden = false;
    box.querySelector('.send').focus();
  }
  box.querySelector('time').textContent = talkClock(long);
  if (mine.recorder.state !== 'recording') return;
  if (long >= longestVoice) { mine.recorder.pause(); return notice('음성 메시지는 10분까지 보낼 수 있습니다. 여기까지 보내거나 지울 수 있습니다.'); }
  mine.ear.getFloatTimeDomainData(heard);
  mine.bars.push(Math.min(1, Math.sqrt(heard.reduce((sum, v) => sum + v * v, 0) / heard.length) * 4));
  const last = mine.bars.slice(-96);
  box.querySelectorAll('s').forEach((bar, i) => bar.style.setProperty('--h', last[i - 96 + last.length] ?? 0));
}
function endVoice() {
  const mine = taking;
  taking = undefined;
  $('taking').hidden = true;
  clearInterval(mine?.timer);
  mine?.sound?.close().catch(() => { });
  if (mine?.recorder?.state !== 'inactive') mine?.recorder?.stop();
  stopTracks(mine?.mic);
}
/** 녹음하다 다른 방으로 옮겼을 때. 엉뚱한 방으로 가지 않게 물어보고, 그만두면 이어서 녹음함. */
async function sureOf(mine) {
  const to = state.rooms.find(r => r.id === mine.to), since = Date.now(), going = mine.recorder.state === 'recording';
  if (!to) { endVoice(); notice('녹음을 시작한 대화방에서 나와서 보낼 수 없습니다.'); return false; }
  if (going) mine.recorder.pause();
  const yes = await sheet({ title: `${roomName(to)} 방으로 보낼까요?`, ok: '보내기', body: el('p', {}, `지금 보고 있는 방이 아니라 ${roomName(to)} 방에서 녹음을 시작했습니다.`) });
  if (taking !== mine) return false;
  if (!yes && going) { mine.recorder.resume(); mine.at += Date.now() - since; }
  return yes;
}
async function sendVoice() {
  const mine = taking, long = tookFor(mine);
  if (long < .7) { endVoice(); return notice('너무 짧습니다. 말을 다 한 다음 보내기를 눌러 주세요.'); }
  if (mine.to !== room && !await sureOf(mine)) return;
  const whole = new Promise(done => { mine.recorder.onstop = done; });
  endVoice();
  await whole;
  if (answering === mine.reply) answer(null);
  const type = mine.recorder.mimeType || 'audio/mp4';
  hand(mine.to, new File(mine.parts, voiceName(Math.max(1, Math.round(long)), mine.tail), { type }), '', mine.reply);
  $('text').focus();
}

// ── 듣기 ──
const sounds = new Map(); // 대화를 다시 그려도 듣던 것이 이어지게 여기 둠
const speeds = [1, 1.5, 2];
let soundSpeed = speeds.includes(+localStorage.speed) ? +localStorage.speed : 1, hearing;
function soundOf(m) {
  if (sounds.has(m.n)) return sounds.get(m.n);
  const s = { url: `/api/media/${m.n}?show=true`, long: voiceLength(m.media.name) || 1, audio: new Audio(), bars: [] };
  sounds.set(m.n, s);
  s.audio.preload = 'none';
  for (const kind of ['play', 'pause', 'timeupdate', 'ended']) s.audio.addEventListener(kind, () => { if (kind === 'ended') s.audio.currentTime = 0; drawSound(s); });
  s.audio.addEventListener('error', () => { if (s.audio.src) notice('이 소리를 틀지 못했습니다. 받아서 들어 주세요.', '받기', () => get(`/api/media/${m.n}`), true); });
  return s;
}
/** 미리 받아 물결을 그림. 못 풀면 고른 막대로 둠. */
const readSound = s => s.read ??= (async () => {
  try {
    const got = await reach(s.url), all = await got.blob();
    if (!got.ok) return;
    if (!s.audio.src) s.audio.src = URL.createObjectURL(all);
    const wave = (await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await all.arrayBuffer())).getChannelData(0), step = wave.length / 40;
    const tops = Array.from({ length: 40 }, (_, i) => { let top = 0; for (let at = Math.floor(i * step); at < (i + 1) * step; at += 7) top = Math.max(top, Math.abs(wave[at])); return top; });
    const most = Math.max(...tops, .02);
    s.bars = tops.map(top => top / most);
  } catch { }
  drawSound(s);
})();
const soundSeen = new IntersectionObserver(list => { for (const one of list) if (one.isIntersecting) { soundSeen.unobserve(one.target); readSound(one.target.sound); } });
function hearSound(s) {
  if (!s.audio.paused) return s.audio.pause();
  if (hearing !== s) hearing?.audio.pause();
  hearing = s;
  if (!s.audio.src) s.audio.src = far(s.url);
  s.audio.playbackRate = soundSpeed;
  return s.audio.play().catch(error => { if (error.name !== 'AbortError' && !s.audio.error) throw error; });
}
function drawSound(s) {
  const at = s.audio.currentTime, on = !s.audio.paused, part = Math.min(1, at / s.long);
  if (!s.node) return;
  const [play, wave, time, fast] = s.node.children;
  if (play.dataset.on !== String(on)) { play.dataset.on = on; play.title = play.ariaLabel = on ? '멈추기' : '듣기'; play.replaceChildren(icon(on ? 'pause' : 'play')); }
  [...wave.children].forEach((bar, i) => { bar.style.setProperty('--h', s.bars[i] ?? .25); bar.classList.toggle('past', i < part * 40 && at > 0); });
  wave.ariaValueNow = Math.round(at);
  time.textContent = talkClock(at > 0 ? at : s.long);
  fast.textContent = `${soundSpeed}배`;
}
/** 대화 속의 음성 메시지 한 개. */
function voiceNote(m, load) {
  if (!m.n) return el('div', { className: 'voice' }, icon('mic'), el('small', {}, `음성 ${talkClock(voiceLength(m.media.name))}`), load);
  const s = soundOf(m), go = to => { if (!s.audio.src) s.audio.src = far(s.url); s.audio.currentTime = Math.max(0, Math.min(s.long - .1, to)); drawSound(s); };
  s.node = el('div', { className: 'voice' }, el('button', { type: 'button', className: 'icon play', onclick: safely(() => hearSound(s)) }),
    el('div', { className: 'wave', role: 'slider', tabIndex: 0, ariaLabel: '듣는 곳', ariaValueMin: '0', ariaValueMax: String(s.long),
      onclick: event => { const area = event.currentTarget.getBoundingClientRect(); go((event.clientX - area.left) / area.width * s.long); },
      onkeydown: event => { const way = { ArrowLeft: -3, ArrowRight: 3 }[event.key]; if (way) { event.preventDefault(); go(s.audio.currentTime + way); } } }, Array.from({ length: 40 }, () => el('s'))),
    el('small', {}), el('button', { type: 'button', className: 'speed', title: '빠르기', onclick: () => { soundSpeed = localStorage.speed = speeds[(speeds.indexOf(soundSpeed) + 1) % 3]; for (const each of sounds.values()) { each.audio.playbackRate = soundSpeed; drawSound(each); } } }));
  s.node.sound = s;
  drawSound(s);
  if (!s.read) soundSeen.observe(s.node);
  return s.node;
}
