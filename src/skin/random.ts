/** 皮肤用的可复现随机数（mulberry32）：同一个种子每次生成同样的装饰细节、雾团与余烬分布 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 在 [lo, hi] 里均匀取值 */
export function between(random: () => number, range: readonly [number, number]): number {
  return range[0] + (range[1] - range[0]) * random();
}
