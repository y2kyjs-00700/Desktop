'use strict';
// 문서 미리 보기와 파일 안에서 찾기. 그림은 주인의 맥이 그려 줌(Papers.cs).
const papered = name => /\.(docx?|xlsx?|pptx?|hwpx?|pages|numbers|key|rtf|odt)$/i.test(name);
const drawn = e => !e.folder && e.size > 0 && (papered(e.name) || /\.(pdf|txt|md|csv|mp4|mov|m4v)$/i.test(e.name));

// ── 작은 그림 ──
// 하나 그리는 데 1초쯤 걸리므로 보이는 것만, 한 번에 둘씩 받음. 한꺼번에 달라고 하면 다른 일이 그 뒤에 줄을 섬.
const undrawn = [], pictured = new Map();
let drawing = 0;
const nearby = new IntersectionObserver(seen => {
  for (const { isIntersecting, target } of seen) if (isIntersecting) { nearby.unobserve(target); undrawn.push(target); }
  drawNext();
}, { rootMargin: '200px' });
/** 종류 그림을 먼저 두고, 맥이 그려 주면 바꿔 끼움. */
function paper(e) {
  const from = `/api/thumb?path=${q(e.path)}&v=${Date.parse(e.at)}-${e.size}`, node = el('span', { className: 'paper' }, sheetIcon(e.name));
  if (pictured.get(from)) node.replaceChildren(el('img', { src: pictured.get(from), alt: '', draggable: false }));
  else if (!pictured.has(from)) { node.dataset.from = from; nearby.observe(node); }
  return node;
}
function drawNext() {
  while (drawing < 2 && undrawn.length) {
    const node = undrawn.pop(), { from } = node.dataset; // 방금 보이게 된 것부터
    if (!node.isConnected) { nearby.observe(node); continue; }
    drawing++;
    reach(from).then(async r => {
      const made = r.status === 200 && URL.createObjectURL(await r.blob());
      if (r.ok) keepPicture(from, made);
      if (made) node.replaceChildren(el('img', { src: made, alt: '', draggable: false }));
    }).catch(() => { }).then(() => { drawing--; drawNext(); });
  }
}
function keepPicture(from, made) {
  pictured.set(from, made);
  if (pictured.size > 400) pictured.delete(pictured.keys().next().value); // 화면에 걸린 것은 그대로 보임
}

// ── 크게 보기 ──
async function showPaper(stage, name, url) {
  const from = url.replace('/api/download', '/api/paper'), said = el('p', { role: 'status' }, '여는 중');
  stage.append(sheetIcon(name), said);
  const { kind } = await api('GET', from).catch(() => ({}));
  if (kind === 'page') stage.replaceChildren(el('iframe', { sandbox: '', src: `${from}&show=true`, title: name }));
  else if (kind === 'picture') { stage.classList.add('first'); stage.replaceChildren(el('img', { src: `${from}&show=true`, alt: name }), el('p', {}, '첫 쪽만 보입니다. 모두 보려면 받아서 열어 주세요.')); }
  else said.textContent = '이 파일은 미리 볼 수 없습니다. 받아서 열어 주세요.';
}
/** 윈도에서 만든 한글 글은 옛 방식으로 적혀 있을 때가 많아 두 가지로 읽어 봄. */
function readable(bytes) {
  const type = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8', part = { stream: true }; // 앞부분만 받아 글자 가운데가 잘렸을 수 있음
  try { return new TextDecoder(type, { fatal: true }).decode(bytes, part); } catch { return new TextDecoder('euc-kr').decode(bytes, part); }
}
async function showText(stage, name, url) {
  const box = el('pre', { tabIndex: 0 }, '불러오는 중');
  stage.append(box);
  try {
    const r = await reach(url, { headers: { Range: 'bytes=0-204799' } });
    if (!r.ok && r.status !== 416) throw new Error();
    const text = r.status === 416 ? '' : readable(new Uint8Array(await r.arrayBuffer())), whole = Number(r.headers.get('content-range')?.split('/')[1] ?? 0);
    if (tail(name) === 'csv' && text) box.replaceWith(el('div', { className: 'cells', tabIndex: 0 }, el('table', {}, cells(text).slice(0, 1000).map(row => el('tr', {}, row.map(cell => el('td', {}, cell)))))));
    else box.textContent = text || '빈 파일입니다.';
    if (whole > 204800) stage.append(el('p', {}, '앞부분만 보입니다. 모두 보려면 받아서 열어 주세요.'));
  } catch { box.textContent = '열지 못했습니다.'; }
}
/** 쉼표로 나눈 표를 칸으로. 따옴표 안의 쉼표와 줄 바꿈은 글자로 봄. */
function cells(text) {
  const rows = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1).push(quoted?.replaceAll('""', '"') ?? plain);
    if (end !== ',') rows.push([]);
  }
  return rows.filter(row => row.some(Boolean));
}

// ── 파일 안에서 찾기 ──
// 이름으로 찾은 것을 먼저 보이고, 내용에서 찾은 것은 되는 대로 뒤에 붙임.
let insides = { words: '', list: [] };
const withInside = list => insides.words === words ? [...list, ...insides.list.filter(e => !list.some(n => n.path === e.path))] : list;
async function lookInside(still) {
  const asking = words, list = await api('GET', `/api/search/inside?q=${q(asking)}`).catch(() => []);
  insides = { words: asking, list };
  if (!still() || place !== 'found') return;
  shelf = withInside(shelf.filter(e => !e.inside));
  drawShelf();
}
