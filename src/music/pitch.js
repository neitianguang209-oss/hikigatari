// 音の高さと音の番号(MIDI)の行き来・音の大きさ(チューナー用。聞き取りの本体は tunercore.js)

const A4 = 440;
export const freqOf = (m) => A4 * 2 ** ((m - 69) / 12);
export const midiOf = (f) => 69 + 12 * Math.log2(f / A4);

export function rmsOf(x) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
}
