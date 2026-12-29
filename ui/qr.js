'use strict';
// 아이폰으로 찍으면 바로 열리는 네모 그림(QR). 주소 길이만큼만 되면 되므로 9판, 글자 바이트, 고침 단계 L만 만듦.
const boards = [[19, 7], [34, 10], [55, 15], [80, 20], [108, 26], [68, 18, 2], [78, 20, 2], [97, 24, 2], [116, 30, 2]]; // 한 묶음에 든 자료 수, 고침 수, 묶음 수
const [powers, logs] = (() => {
  const powers = [], logs = [];
  for (let i = 0, x = 1; i < 255; i++) { powers[i] = x; logs[x] = i; x = x * 2 ^ (x > 127 ? 0x11d : 0); }
  return [powers, logs];
})();
const times = (a, b) => a && b ? powers[(logs[a] + logs[b]) % 255] : 0;
function mend(data, count) {
  let maker = [1];
  for (let i = 0; i < count; i++) maker = [...maker, 0].map((v, j) => v ^ times(maker[j - 1] ?? 0, powers[i]));
  const rest = [...data, ...Array(count).fill(0)];
  for (let i = 0; i < data.length; i++) { const lead = rest[i]; maker.forEach((m, j) => { rest[i + j] ^= times(m, lead); }); }
  return rest.slice(data.length);
}
const masks = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => ((y >> 1) + Math.floor(x / 3)) % 2, (x, y) => x * y % 2 + x * y % 3, (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2];

/** 칸마다 검으면 1. 너무 길면 null. */
function squares(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const version = boards.findIndex(([data, , blocks = 1]) => data * blocks >= bytes.length + 2) + 1;
  if (!version) return null;
  const [data, fix, blocks = 1] = boards[version - 1], side = version * 4 + 17;
  // 자료: 바이트라는 표시(4), 길이, 글자, 끝, 채움
  const nibbles = [4, bytes.length >> 4, bytes.length & 15, ...bytes.flatMap(b => [b >> 4, b & 15]), 0];
  const all = [];
  for (let i = 0; i < nibbles.length; i += 2) all.push(nibbles[i] << 4 | (nibbles[i + 1] ?? 0));
  for (let i = 0; all.length < data * blocks; i++) all.push(i % 2 ? 0x11 : 0xec);
  const parts = Array.from({ length: blocks }, (_, i) => all.slice(i * data, (i + 1) * data)), fixes = parts.map(p => mend(p, fix));
  const weave = rows => rows[0].flatMap((_, i) => rows.map(r => r[i]));
  const bits = [...weave(parts), ...weave(fixes)].flatMap(b => Array.from({ length: 8 }, (_, i) => b >> 7 - i & 1));

  const board = Array.from({ length: side }, () => Array(side)), set = (x, y, v) => { if (x >= 0 && y >= 0 && x < side && y < side) board[y][x] = v ? 1 : 0; };
  for (let i = 0; i < side; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [side - 4, 3], [3, side - 4]])
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const far = Math.max(Math.abs(x), Math.abs(y)); set(cx + x, cy + y, far !== 2 && far !== 4); }
  const spots = version === 1 ? [] : version < 7 ? [6, side - 7] : [6, (side - 1) / 2, side - 7];
  for (const cy of spots) for (const cx of spots) {
    if (cx === 6 && cy === 6 || cx === 6 && cy === side - 7 || cy === 6 && cx === side - 7) continue;
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  }
  const check = (value, long, by) => { let rest = value << long; for (let i = 31; i >= long; i--) if (rest >>> i & 1) rest ^= by << i - long; return value << long | rest; };
  if (version > 6) { const sign = check(version, 12, 0x1f25); for (let i = 0; i < 18; i++) { const a = Math.floor(i / 3), b = side - 11 + i % 3; set(a, b, sign >> i & 1); set(b, a, sign >> i & 1); } }
  const form = (put, mask) => {
    const sign = check(1 << 3 | mask, 10, 0x537) ^ 0x5412, bit = i => sign >> i & 1;
    for (let i = 0; i < 8; i++) { put(side - 1 - i, 8, bit(i)); put(8, i < 6 ? i : i + 1, bit(i)); }
    for (let i = 8; i < 15; i++) { put(8, side - 15 + i, bit(i)); put(i === 8 ? 7 : 14 - i, 8, bit(i)); }
    put(8, side - 8, 1);
  };
  form(set, 0);
  const free = [];
  for (let right = side - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < side; i++) for (const x of [right, right - 1]) { const y = up ? side - 1 - i : i; if (board[y][x] === undefined) free.push([x, y]); }
  }
  // 여덟 가지 무늬 가운데 가장 고르게 섞이는 것을 고름.
  return masks.map((mask, n) => {
    const made = board.map(row => [...row]);
    free.forEach(([x, y], i) => { made[y][x] = (bits[i] ?? 0) ^ (mask(x, y) === 0 ? 1 : 0); });
    form((x, y, v) => { made[y][x] = v ? 1 : 0; }, n);
    let bad = 0;
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const v = made[y][x];
      if (v === made[y][x + 1] && v === made[y + 1]?.[x] && v === made[y + 1]?.[x + 1]) bad += 3;
      if (x > 3 && [1, 2, 3, 4].every(i => made[y][x - i] === v)) bad++;
      if (y > 3 && [1, 2, 3, 4].every(i => made[y - i][x] === v)) bad++;
    }
    return { made, bad };
  }).reduce((a, b) => b.bad < a.bad ? b : a).made;
}
function qr(text) {
  const board = squares(text);
  if (!board) return false;
  const node = el('div', { className: 'qr', role: 'img', ariaLabel: '아이폰 사진기로 찍으면 열리는 그림' }), side = board.length + 4;
  node.innerHTML = `<svg viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges"><path d="${board.flatMap((row, y) => row.map((v, x) => v ? `M${x + 2} ${y + 2}h1v1h-1z` : '')).join('')}"/></svg>`;
  return node;
}
