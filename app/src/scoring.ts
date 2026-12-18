// Answer checking and scoring. Pure functions with no I/O, so they're easy to test.
//
// A question's accepted answers are a list: the first is the "official" answer shown to
// teams, the rest are alternatives (e.g. ["Rory McIlroy", "McIlroy"]).
//
// judge() returns:
//   1      a match (after normalising case, accents, punctuation, "the/a/an", number words)
//   0      wrong (or blank)
//   '?'    close but not exact: the host should decide
//   null   no accepted answer is stored, so it can't be auto-marked

export type Verdict = 1 | 0 | '?' | null;

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};

/** Lower-case, strip accents and punctuation, drop leading articles, turn number words into digits. */
export function normalise(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\b[a-z]+\b/g, (w) => (w in NUMBER_WORDS ? String(NUMBER_WORDS[w]) : w))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Typo distance: insertions, deletions, substitutions and swapped neighbouring letters
 * ("Oxfrod") each count as one. Gives up early (returns 9) when lengths differ by more than 3.
 */
export function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 9;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** A stored answer like "1789-1799" accepts any single year in that range. */
function yearRange(key: string): [number, number] | null {
  const m = /^(\d{3,4}) (\d{3,4})$/.exec(key);
  if (!m) return null;
  const lo = Number(m[1]), hi = Number(m[2]);
  return lo < hi ? [lo, hi] : null;
}

const isNumberList = (key: string) => /^[\d ]+$/.test(key) && key.includes(' ');

export function judge(answer: unknown, accepted: readonly string[]): Verdict {
  const a = normalise(answer);
  if (!a) return 0;
  const keys = accepted.map(normalise).filter(Boolean);
  if (!keys.length) return null;

  for (const k of keys) if (a === k || a.replace(/ /g, '') === k.replace(/ /g, '')) return 1;
  for (const k of keys) {
    const r = yearRange(k);
    if (r && /^\d{3,4}$/.test(a) && Number(a) >= r[0] && Number(a) <= r[1]) return 1;
  }

  for (const k of keys) {
    if (/^\d+$/.test(k) && /^\d+$/.test(a)) continue; // a wrong number is just wrong
    if (k.length >= 4 && editDistance(a, k) <= Math.max(1, Math.floor(k.length / 4))) return '?';
    if (isNumberList(k)) continue; // reshuffles of a number list aren't "close"
    const aw = a.split(' '), kw = k.split(' ');
    if (kw.every((w) => aw.includes(w))) return '?';
    if (a.length >= 3 && aw.every((w) => kw.includes(w))) return '?';
  }
  return 0;
}

/**
 * An accepted answer like "3, 7, 9, 5, 1" is an ordering question: one point per item in
 * the right position. Returns the number of items (the question's maximum), or 0 if the
 * answer isn't an ordering.
 */
export function orderLength(answer: string | undefined): number {
  const k = String(answer ?? '');
  const nums = k.match(/\d+/g);
  return nums && nums.length >= 3 && /^[\d,\s]+$/.test(k) ? nums.length : 0;
}

export function orderScore(answer: unknown, key: string): number {
  const got = String(answer ?? '').match(/\d+/g) ?? [];
  const want = key.match(/\d+/g) ?? [];
  return want.reduce((n, x, i) => n + (got[i] === x ? 1 : 0), 0);
}

/** Points available for one question: the number of items for orderings, otherwise 1. */
export function questionMax(accepted: readonly string[]): number {
  return orderLength(accepted[0]) || 1;
}

export type Mark = number; // 0, 0.5, 1, or 0..N for ordering questions
export type RoundMarks = Record<number, Mark>;

/** A round's score. In a wipeout round, any answer marked 0 makes the whole round 0. */
export function roundScore(marks: RoundMarks | undefined, wipeout: boolean): number {
  const vals = Object.values(marks ?? {});
  if (wipeout && vals.some((v) => v === 0)) return 0;
  return vals.reduce((a, b) => a + (Number(b) || 0), 0);
}

export function isWipedOut(marks: RoundMarks | undefined, wipeout: boolean): boolean {
  return wipeout && Object.values(marks ?? {}).some((v) => v === 0);
}

/**
 * What auto-marking does with one answer. `mark` is undefined when the question should be
 * left unmarked (no stored answer, or a blank in a wipeout round).
 */
export function autoMarkAnswer(
  answer: unknown,
  accepted: readonly string[],
  wipeout: boolean,
): { mark?: Mark; flag: boolean } {
  const blank = !String(answer ?? '').trim();
  if (!accepted.length) return { flag: false };
  if (wipeout && blank) return { flag: false };
  if (orderLength(accepted[0])) return { mark: blank ? 0 : orderScore(answer, accepted[0]), flag: false };
  const v = judge(answer, accepted);
  if (v === '?') return { flag: true };
  if (v === null) return { flag: false };
  return { mark: v, flag: false };
}
