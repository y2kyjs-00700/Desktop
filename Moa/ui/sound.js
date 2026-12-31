'use strict';
// 소리를 작게 줄여 내보내고, 온 소리를 고르게 이어 트는 곳. 말하는 기기끼리 바로 이어지지 않을 때만 씀(voice.js). 1초에 16000번 재고, 한 번을 한 글자로 줄임.
const Rate = 16000, Pack = 640; // 한 묶음은 0.04초
const squeeze = v => {
  const n = Math.min(32635, Math.abs(v) * 32768) + 132, top = Math.floor(Math.log2(n)) - 7;
  return (v < 0 ? 0x80 : 0) | top << 4 | (n >> top + 3 & 15);
};
const spread = Float32Array.from({ length: 256 }, (_, c) => (c & 0x80 ? -1 : 1) * (((c & 15 | 16) << (c >> 4 & 7) + 3) + (4 << (c >> 4 & 7)) - 132) / 32768);

registerProcessor('ear', class extends AudioWorkletProcessor {
  pack = new Uint8Array(Pack); size = 0; sum = 0; count = 0; turn = 0; loud = 0;
  process([[heard]]) {
    for (const v of heard ?? []) {
      this.sum += v;
      this.count++;
      this.turn += Rate / sampleRate;
      if (this.turn < 1) continue;
      this.turn -= 1;
      const mean = this.sum / this.count;
      this.loud = Math.max(this.loud, Math.abs(mean));
      this.pack[this.size++] = squeeze(mean);
      this.sum = this.count = 0;
      if (this.size < Pack) continue;
      this.port.postMessage([this.pack, this.loud]);
      this.size = this.loud = 0;
    }
    return true;
  }
});

registerProcessor('mouth', class extends AudioWorkletProcessor {
  waiting = []; have = 0; at = 0; on = false; last = 0;
  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      this.waiting.push(data);
      this.have += data.length;
      while (this.have > Rate * .6) { this.have -= this.waiting.shift().length - Math.floor(this.at); this.at = 0; } // 밀린 소리는 버려 말이 늦어지지 않게
      let loud = 0;
      for (const c of data) loud = Math.max(loud, Math.abs(spread[c]));
      this.port.postMessage(loud);
    };
  }
  process(_, [[out]]) {
    if (!this.on && this.have >= Rate * .12) this.on = true; // 조금 모은 다음 틀어야 끊기지 않음
    for (let i = 0; i < out.length; i++) {
      if (this.on && !this.waiting.length) { this.on = false; this.have = 0; }
      if (!this.on) { out[i] = this.last *= .98; continue; }
      const pack = this.waiting[0], here = Math.floor(this.at), part = this.at - here, now = spread[pack[here]], next = spread[pack[here + 1] ?? this.waiting[1]?.[0] ?? pack[here]];
      out[i] = this.last = now + (next - now) * part;
      this.at += Rate / sampleRate;
      const step = Math.floor(this.at) - here;
      this.have -= step;
      if (this.at >= pack.length) { this.at -= pack.length; this.waiting.shift(); }
    }
    return true;
  }
});
