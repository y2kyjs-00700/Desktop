'use strict';
// 말하기와 전화. 소리는 말하는 사람들끼리 바로 오가고, 모아는 서로 찾게만 해 줌(Voice.cs).
Object.assign(lines, {
  call: '<path d="M7.200 4.500 9.300 4.200l2 4.400-2 1.600a11 11 0 0 0 4.500 4.500l1.600-2 4.400 2-.3 2.100a2.500 2.500 0 0 1-2.600 2.200A13.700 13.700 0 0 1 5 7.100a2.500 2.500 0 0 1 2.200-2.600z"/>',
  mic: '<rect x="9" y="3.500" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v2.700"/>',
  nomic: '<path d="M9 9.500V6.500a3 3 0 0 1 6 0v5a3 3 0 0 1-.3 1.300M12.600 14.400A3 3 0 0 1 9 11.500M5.500 11.500a6.500 6.500 0 0 0 10.700 5M18 13.700a6.500 6.500 0 0 0 .5-2.200M12 18v2.700M4.500 4.500l15 15"/>',
  camera: '<rect x="3.500" y="6.500" width="12" height="11" rx="2.200"/><path d="m15.500 11.200 5-3v7.600l-5-3"/>',
  waves: '<path d="M4 10.500v3M8 7.500v9M12 5v14M16 8.500v7M20 10.500v3"/>',
  play: '<path d="M8 5.500v13l10.500-6.500z" fill="currentColor"/>', pause: '<path d="M8.500 6.500v11M15.500 6.500v11" stroke-width="3.200"/>',
});
const roads = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];
let talking, ringing, beating; // 내가 말하고 있는 방, 울리는 전화, 소리 크기를 재는 것
const talkClock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());

/** 맥이나 브라우저에 마이크를 달라고 함. 안 되면 까닭과 할 일을 알려 줌. */
async function openMic(video) {
  const word = video ? '카메라' : '마이크';
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(`이 화면에서는 ${word}를 쓸 수 없습니다. 모아 주소를 사파리나 크롬에서 열어 주세요.`);
  try {
    return await navigator.mediaDevices.getUserMedia(video ? { video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } } } : { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    throw new Error(error.name === 'NotFoundError' ? `${word}가 없습니다. ${word}를 꽂고 다시 눌러 주세요.`
      : error.name === 'NotAllowedError' ? mac ? `${word}를 쓰지 못하게 되어 있습니다. 맥의 시스템 설정 > 개인정보 보호 및 보안 > ${word}에서 모아를 켜 주세요.` : `${word}를 쓰지 못하게 되어 있습니다. 화면에서 허락을 묻거든 허용을 눌러 주세요.`
        : `${word}를 켜지 못했습니다. 다른 프로그램이 쓰고 있는지 확인해 주세요.`);
  }
}
function tellMoa(what) {
  if (socket?.readyState !== 1) throw new Error('모아에 닿지 않습니다. 이어진 다음 다시 눌러 주세요.');
  socket.send(JSON.stringify(what));
}
const tellState = () => { try { tellMoa({ voice: 'state', muted: talking.muted, camera: !!talking.eye }); } catch { } }; // 다시 이어질 때 또 알림

// ── 들어가고 나오기 ──
async function joinTalk(id, answer) {
  if (talking?.room === id) return;
  hangUp();
  const mine = talking = { room: id, muted: false, peers: new Map() };
  drawVoice();
  try {
    const mic = await openMic();
    if (talking !== mine) return stopTracks(mic); // 허락을 묻는 사이에 그만둠
    mine.mic = mic;
    tellMoa({ voice: 'join', room: id, answer });
    mine.line = socket;
    mic.getAudioTracks()[0].onended = () => { if (talking === mine) safely(newMic)(); }; // 이어폰을 뺐을 때
    beating ??= setInterval(talkBeat, 250);
  } catch (error) {
    if (talking === mine) endTalk();
    throw error;
  }
}
async function newMic() {
  const mine = talking, mic = await openMic();
  if (talking !== mine) return stopTracks(mic);
  mine.mic = mic;
  for (const track of mic.getTracks()) track.enabled = !mine.muted;
  (await mine.via)?.listen();
  for (const p of mine.peers.values()) await p.mouth?.replaceTrack(mic.getAudioTracks()[0]);
}
function hangUp() {
  if (!talking) return;
  try { tellMoa({ voice: 'leave' }); } catch { } // 끊겨 있으면 모아가 알아서 뺌
  endTalk();
}
function endTalk() {
  const mine = talking;
  talking = undefined;
  clearInterval(beating);
  beating = undefined;
  if (!mine) return;
  for (const id of [...mine.peers.keys()]) unlinkFrom(mine, id);
  stopTracks(mine.mic);
  mine.eye?.stop();
  mine.bell?.();
  mine.via?.then(via => via.sound.close()).catch(() => { });
  if (state) lookVoice();
}
addEventListener('pagehide', () => { if (talking) hangUp(); });
function muteMe() {
  talking.muted = !talking.muted;
  for (const track of talking.mic?.getTracks() ?? []) track.enabled = !talking.muted;
  tellState();
  drawVoice();
}
async function lookAtMe() {
  const mine = talking;
  if (mine.eye) {
    mine.eye.stop();
    mine.eye = mine.screen = undefined;
    for (const p of mine.peers.values()) if (p.eye) { p.pc.removeTrack(p.eye); p.eye = undefined; }
  } else {
    const [eye] = (await openMic(true)).getVideoTracks();
    if (talking !== mine) return eye.stop();
    mine.eye = eye;
    mine.screen = screenOf(eye, 'me');
    for (const p of mine.peers.values()) showEye(p);
  }
  tellState();
  drawVoice();
}
const screenOf = (track, kind = '') => { const node = el('video', { className: kind, muted: true, autoplay: true, playsInline: true, srcObject: new MediaStream([track]) }); node.play().catch(() => { }); return node; };

// ── 사람마다 하나씩 바로 잇기 ──
const sendTo = (p, data) => { try { tellMoa({ voice: 'signal', to: p.id, data }); } catch { } };
/** 한 사람과 주고받는 일은 차례대로 함. 섞이면 이어지지 않음. */
const linkTurn = (p, work) => { p.work = p.work.then(() => p.pc.signalingState !== 'closed' && work()).catch(error => console.warn('말하기', error)); };
function linkTo(id) {
  const mine = talking, pc = new RTCPeerConnection({ iceServers: roads });
  const p = { id, pc, polite: mine.you > id, work: Promise.resolve(), sound: new Audio() };
  mine.peers.set(id, p);
  pc.onicecandidate = event => { if (event.candidate) sendTo(p, { ice: event.candidate }); };
  pc.onnegotiationneeded = () => linkTurn(p, async () => {
    if (pc.signalingState !== 'stable') return;
    await pc.setLocalDescription();
    sendTo(p, { sdp: pc.localDescription });
  });
  pc.ontrack = ({ track }) => {
    if (track.kind === 'video') p.screen = screenOf(track);
    else { p.near = new MediaStream([track]); playSound(p); }
    drawVoice();
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') { clearTimeout(p.late); p.ok = true; p.round = p.bad = p.again = false; playSound(p); }
    else if (pc.connectionState === 'disconnected') linkWait(p);
    else if (pc.connectionState === 'failed') {
      safely(viaMoa)(p);
      if (!p.again) pc.restartIce(); // 와이파이가 바뀐 것일 수 있으므로 바로 가는 길을 한 번 더 찾아 봄
      p.again = true;
    }
    drawVoice();
  };
  linkWait(p);
  return p;
}
const linkWait = p => { clearTimeout(p.late); p.late = setTimeout(safely(viaMoa), 4000, p); };

// ── 바로 이어지지 않을 때 ──
/** 이 사람과의 소리를 모아를 거쳐 주고받음. 그사이 바로 이어지면 저절로 그만둠. */
async function viaMoa(p) {
  const mine = talking, needed = () => talking === mine && mine.peers.get(p.id) === p && p.pc.connectionState !== 'connected';
  if (!mine || !needed() || p.round) return;
  p.ok = false;
  try {
    const via = await (mine.via ??= openVia(mine));
    if (!needed() || p.round) return;
    if (!p.far) {
      const out = via.sound.createMediaStreamDestination();
      p.far = out.stream;
      p.voice = new AudioWorkletNode(via.sound, 'mouth', { numberOfInputs: 0, outputChannelCount: [1] });
      p.voice.port.onmessage = ({ data }) => { p.level = data; p.heardAt = Date.now(); };
      p.voice.connect(out);
    }
    p.round = true;
    p.bad = false;
    playSound(p);
  } catch (error) {
    if (!needed()) return;
    mine.via = undefined;
    p.bad = true;
    console.warn('말하기', error);
    notice(`${talkerName(p.id)} 님과 소리가 이어지지 않습니다. 끊고 다시 걸어 주세요.`, null, null, true);
  }
  drawVoice();
}
async function openVia(mine) {
  const sound = new AudioContext();
  if (sound.state !== 'running') { sound.resume().catch(() => { }); addEventListener('pointerdown', () => sound.resume().catch(() => { }), { once: true }); }
  await sound.audioWorklet.addModule('/sound.js');
  const ear = new AudioWorkletNode(sound, 'ear', { outputChannelCount: [1] });
  let from;
  const listen = () => { from?.disconnect(); from = sound.createMediaStreamSource(mine.mic); from.connect(ear); };
  ear.port.onmessage = ({ data: [pack, loud] }) => {
    mine.level = loud;
    if (talking !== mine || mine.muted || mine.line !== socket || socket.readyState !== 1 || socket.bufferedAmount > 20000) return; // 밀리면 버려 말이 늦어지지 않게
    for (const p of mine.peers.values()) if (p.round) {
      p.parcel ??= new Uint8Array(32 + pack.length);
      new TextEncoder().encodeInto(p.id, p.parcel);
      p.parcel.set(pack, 32);
      socket.send(p.parcel);
    }
  };
  ear.connect(sound.destination); // 아무 소리도 내지 않지만 이어 두어야 돎
  listen();
  return { sound, listen };
}
/** 모아를 거쳐 온 소리. 앞의 32글자는 보낸 기기. */
function carried(bytes) {
  const p = talking?.peers.get(new TextDecoder().decode(bytes.slice(0, 32)));
  if (!p || p.pc.connectionState === 'connected') return;
  if (p.round) p.voice.port.postMessage(new Uint8Array(bytes, 32)); else safely(viaMoa)(p);
}
function playSound(p) {
  const from = p.round ? p.far : p.near;
  if (!from || p.sound.srcObject === from) return;
  p.sound.srcObject = from;
  p.sound.play().catch(() => { });
}
function unlinkFrom(mine, id) {
  const p = mine.peers.get(id);
  mine.peers.delete(id);
  clearTimeout(p.late);
  p.pc.onconnectionstatechange = null;
  p.pc.close();
  p.sound.srcObject = null;
  p.voice?.disconnect();
}
function giveSound(p) {
  p.mouth = p.pc.addTrack(talking.mic.getAudioTracks()[0], talking.mic);
  showEye(p);
}
function showEye(p) {
  if (!talking.eye || p.eye || !p.mouth) return;
  p.eye = p.pc.addTrack(talking.eye, talking.mic);
  const how = p.eye.getParameters();
  if (how.encodings?.[0]) { how.encodings[0].maxBitrate = 600000; p.eye.setParameters(how).catch(() => { }); }
}
function signalled(id, data) {
  if (!talking?.you) return;
  const p = talking.peers.get(id) ?? linkTo(id), { pc } = p;
  linkTurn(p, async () => {
    if (data.ice) return await pc.addIceCandidate(data.ice).catch(error => { if (!p.deaf) throw error; });
    if (!data.sdp) return;
    // 둘이 한꺼번에 말을 꺼냈으면 한쪽이 물러남.
    p.deaf = data.sdp.type === 'offer' && pc.signalingState !== 'stable' && !p.polite;
    if (p.deaf) return;
    await pc.setRemoteDescription(data.sdp);
    if (data.sdp.type !== 'offer') return;
    if (!p.mouth) giveSound(p);
    await pc.setLocalDescription();
    sendTo(p, { sdp: pc.localDescription });
  });
}
addEventListener('online', () => { for (const p of talking?.peers.values() ?? []) p.pc.restartIce(); });

// ── 모아가 알려 온 것 ──
function talked({ room: id, talk }) {
  if (talk) state.talks[id] = talk; else delete state.talks[id];
  lookVoice();
}
function voiced(event) {
  if (event.from) return signalled(event.from, event.data);
  if (event.you) {
    if (talking?.room !== event.room || !talking.mic) { try { tellMoa({ voice: 'leave' }); } catch { } return; }
    for (const id of [...talking.peers.keys()]) unlinkFrom(talking, id); // 끊겼다 다시 이은 것이면 처음부터
    talking.you = event.you;
    for (const id of event.others) giveSound(linkTo(id)); // 나중에 온 쪽이 먼저 말을 검
    if (talking.muted || talking.eye) tellState();
    return drawVoice();
  }
  if (talking?.room === event.room) endTalk();
  notice(event.no ?? event.off);
}
/** 상태가 바뀔 때마다. 나를 뺀 것이면 끝내고, 나간 사람은 끊고, 전화가 왔으면 울림. */
function lookVoice() {
  const now = Date.now();
  for (const t of Object.values(state.talks)) t.at ??= now - t.ago;
  if (talking?.line && talking.line !== socket && socket?.readyState === 1) { // 끊겼다 다시 이어짐
    talking.line = socket;
    talking.you = undefined;
    tellMoa({ voice: 'join', room: talking.room, back: true });
  } else if (talking?.you && talking.line === socket) {
    const who = state.talks[talking.room]?.who ?? [];
    if (!who.some(w => w.id === talking.you)) return endTalk();
    for (const id of [...talking.peers.keys()]) if (!who.some(w => w.id === id)) unlinkFrom(talking, id);
  }
  if (talking) {
    const calling = state.talks[talking.room]?.ring === state.me.id;
    if (calling) talking.bell ??= callBell(true); else { talking.bell?.(); talking.bell = undefined; }
  }
  const coming = Object.keys(state.talks).find(id => state.talks[id].ring && state.talks[id].ring !== state.me.id && talking?.you === undefined && state.rooms.some(r => r.id === id));
  if (ringing && ringing.room !== coming) { ringing.stop(); ringing = undefined; }
  if (coming && !ringing) ringing = ringCall(state.rooms.find(r => r.id === coming));
  drawVoice();
  drawRooms();
}

/** 띠링 하는 소리. 돌려주는 것을 부르면 그침. */
function callBell(soft) {
  let sound;
  try { sound = new AudioContext(); } catch { return () => { }; }
  const out = sound.createGain();
  out.gain.value = soft ? .05 : .2;
  out.connect(sound.destination);
  const ding = () => (soft ? [440, 440] : [784, 988, 1175, 988]).forEach((tone, i) => {
    const note = sound.createOscillator(), loud = sound.createGain(), at = sound.currentTime + i * (soft ? .5 : .17);
    note.frequency.value = tone;
    loud.gain.setValueAtTime(0, at);
    loud.gain.linearRampToValueAtTime(1, at + .02);
    loud.gain.exponentialRampToValueAtTime(.001, at + (soft ? .4 : .34));
    note.connect(loud).connect(out);
    note.start(at);
    note.stop(at + .5);
  });
  ding();
  const again = setInterval(ding, soft ? 3200 : 2200);
  return () => { clearInterval(again); sound.close().catch(() => { }); };
}
function ringCall(r) {
  const why = el('p', { className: 'why', role: 'alert', hidden: true }), hush = muted.has(r.id) ? () => { } : callBell();
  const take = el('button', { type: 'button', className: 'main take' }, icon('call'), '받기'), no = el('button', { type: 'button', className: 'main danger' }, icon('call'), '거절');
  const box = el('dialog', { className: 'sheet ring', ariaLabel: `${roomName(r)} 님의 전화` }, el('div', { tabIndex: -1, autofocus: true }, roomFace(r, 'big'), el('h2', {}, roomName(r)), el('p', {}, '전화가 왔습니다'), why, el('div', { className: 'row' }, no, take)));
  no.onclick = safely(() => tellMoa({ voice: 'decline', room: r.id }));
  take.onclick = async () => {
    take.disabled = true;
    try { show('chat'); if (room !== r.id) await openRoom(r.id); await joinTalk(r.id, true); }
    catch (error) { why.textContent = error.message; why.hidden = false; }
    take.disabled = false;
  };
  box.addEventListener('cancel', event => event.preventDefault()); // 글을 쓰다 누른 글쇠로 끊기지 않게
  document.body.append(box);
  box.showModal();
  if (!muted.has(r.id) && (document.hidden || !document.hasFocus())) native('notify', { title: roomName(r), body: '전화가 왔습니다', room: r.id });
  return { room: r.id, stop: () => { hush(); box.close(); box.remove(); } };
}

// ── 그리기 ──
const talkerName = id => person(state.talks[talking?.room]?.who.find(w => w.id === id)?.member)?.name ?? '나간 사람';
const talkNames = t => t.who.map(w => w.member === state.me.id ? '나' : person(w.member)?.name).filter(Boolean).join(', ');
const dockTitle = el('button', { type: 'button', className: 'open', onclick: safely(async () => { show('chat'); await openRoom(talking.room); }) });
const dockWho = el('div', { className: 'talkers' }), dockScreens = el('div', { className: 'screens' });
const dockMute = el('button', { type: 'button', className: 'icon', onclick: muteMe }), dockEye = el('button', { type: 'button', className: 'icon', onclick: safely(lookAtMe) }, icon('camera'));
const dockEnd = el('button', { type: 'button', className: 'icon end', onclick: hangUp }, icon('call'));
$('dock').append(dockTitle, dockWho, el('div', { className: 'keys' }, dockMute, dockEye, dockEnd), dockScreens);
$('talk-call').append(icon('call'));
$('talk-call').onclick = safely(() => joinTalk(room));

/** 지금 이어진 모습을 한마디로. */
function talkWord(r, t) {
  const peers = [...talking.peers.values()];
  if (!r.direct) return peers.some(p => p.bad) ? '이어지지 않는 사람이 있음' : !t || t.who.length < 2 ? '다른 사람을 기다리는 중' : `${t.who.length}명이 말하는 중`;
  if (!t) return '거는 중';
  if (t.ring) return other(r)?.online ? '거는 중' : '지금 모아에 없음. 들어오면 울립니다';
  return peers[0]?.bad ? '소리가 이어지지 않음' : peers[0]?.ok || peers[0]?.round ? talkClock((Date.now() - t.at) / 1000) : '잇는 중';
}
function drawVoice() {
  const r = here(), t = r && state.talks[r.id], inside = !!talking && talking.room === r?.id;
  $('talk-call').title = $('talk-call').ariaLabel = r?.direct ? '전화하기' : '말하기';
  $('talk-call').hidden = inside;
  $('talk-call').disabled = !!r?.direct && !other(r);
  $('talk-bar').hidden = !t || inside;
  if (t && !inside) {
    const mine = t.who.some(w => w.member === state.me.id), calling = t.ring && t.ring !== state.me.id;
    $('talk-bar').replaceChildren(icon('waves'), el('span', {}, r.direct ? calling ? `${roomName(r)} 님이 전화하는 중` : '다른 기기에서 통화 중' : `${talkNames(t)} 말하는 중`),
      el('button', { type: 'button', className: 'main', onclick: safely(() => joinTalk(r.id, !!calling)) }, r.direct ? calling ? '받기' : '여기서 이어 하기' : mine ? '여기서 이어 하기' : '들어가기'));
  }
  const at = talking && state.rooms.find(r => r.id === talking.room);
  $('dock').hidden = !at;
  if (!at) return dockScreens.replaceChildren();
  const now = state.talks[at.id], who = now?.who ?? [];
  dockTitle.replaceChildren(el('strong', {}, roomName(at)), el('small', {}, talkWord(at, now)));
  dockWho.hidden = at.direct;
  if (!at.direct) dockWho.replaceChildren(...who.map(w => el('span', { className: 'talker', dataset: { who: w.id } }, face({ id: w.member, name: person(w.member)?.name ?? '?' }, 'small'), el('span', {}, w.member === state.me.id ? '나' : person(w.member)?.name ?? '나간 사람'), w.muted && icon('nomic'))));
  dockMute.replaceChildren(icon(talking.muted ? 'nomic' : 'mic'));
  dockMute.title = dockMute.ariaLabel = talking.muted ? '내 소리 켜기' : '내 소리 끄기';
  dockMute.ariaPressed = String(talking.muted);
  dockEye.hidden = !at.direct || !talking.you || !!now?.ring || [...talking.peers.values()].some(p => p.round); // 모아를 거칠 때는 소리만 보냄
  dockEye.title = dockEye.ariaLabel = talking.eye ? '얼굴 감추기' : '얼굴 보이기';
  dockEye.ariaPressed = String(!!talking.eye);
  dockEnd.title = dockEnd.ariaLabel = at.direct ? '끊기' : '그만 말하기';
  sync(dockScreens, [...[...talking.peers.values()].filter(p => p.screen && !p.round && who.find(w => w.id === p.id)?.camera).map(p => p.screen), ...(talking.screen ? [talking.screen] : [])]);
  for (const screen of dockScreens.children) if (screen.paused) screen.play().catch(() => { });
}
/** 들려오는 크기. 자주 물어도 소리가 밀리지 않는 쪽으로 봄(getStats를 자주 부르면 소리가 늦어짐). */
const loudnessOf = p => p.round ? Date.now() - p.heardAt < 300 ? p.level : 0 : p.pc.getReceivers().find(r => r.track.kind === 'audio')?.getSynchronizationSources?.()[0]?.audioLevel ?? 0;
const myLoudness = async part => { for (const s of (await part?.getStats())?.values() ?? []) if (s.type === 'media-source' && s.audioLevel !== undefined) return s.audioLevel; return 0; };
/** 누가 말하는지 빛나게 함. 화면이 가려져 있으면(게임을 할 때) 재지 않음. */
function talkBeat() {
  holdScreen();
  if (!talking || document.hidden) return;
  const mine = talking, r = state.rooms.find(r => r.id === mine.room), t = state.talks[mine.room];
  if (!r || !t) return;
  if (r.direct) { const small = dockTitle.querySelector('small'), word = talkWord(r, t); if (small && small.textContent !== word) small.textContent = word; return; }
  const loud = mine.loud ??= new Map(), now = Date.now(), hear = (id, level) => { if (level > .015) loud.set(id, Date.now()); };
  for (const p of mine.peers.values()) hear(p.id, loudnessOf(p));
  if (!mine.muted && mine.level && [...mine.peers.values()].some(p => p.round)) hear(mine.you, mine.level);
  else if (!mine.muted && !(now - mine.askedAt < 700)) { mine.askedAt = now; myLoudness([...mine.peers.values()].find(p => p.ok)?.mouth).then(level => hear(mine.you, level), () => { }); }
  for (const spot of dockWho.children) spot.classList.toggle('loud', now - (loud.get(spot.dataset.who) ?? 0) < (spot.dataset.who === mine.you ? 1000 : 600)); // 말 사이에 깜박이지 않게 조금 남겨 둠
}
/** 대화에 남는 통화 줄. 다른 알림과 달리 이름을 붙이지 않음. */
const callWord = m => /^(통화 \d|받지 않은 전화$)/.test(m.text) && (m.from === state.me.id ? m.text.replace('받지 않은', '상대가 받지 않은') : m.text);
