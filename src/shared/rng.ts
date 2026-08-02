/**
 * A tiny seeded PRNG (mulberry32). Deterministic across platforms, which means
 * a board is fully reproducible from its seed — handy for tests, for replaying
 * a reported bug, and for letting a host re-roll a board they liked.
 */
export interface Rng {
  (): number;
  int(maxExclusive: number): number;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
}

function hashSeed(seed: string): number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return h >>> 0;
}

export function createRng(seed: string): Rng {
  let a = hashSeed(seed);

  const next = (() => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as Rng;

  next.int = (maxExclusive: number) => Math.floor(next() * maxExclusive);

  next.pick = <T>(items: readonly T[]): T => items[next.int(items.length)];

  /** Fisher-Yates, returning a new array. */
  next.shuffle = <T>(items: readonly T[]): T[] => {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = next.int(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  return next;
}

export function randomSeed(): string {
  return Math.random().toString(36).slice(2, 10);
}
