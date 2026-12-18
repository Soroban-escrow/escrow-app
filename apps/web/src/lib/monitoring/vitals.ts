/** Share of page loads whose Core Web Vitals are reported. Default 10%. */
export const DEFAULT_VITALS_SAMPLE_RATE = 0.1;

/** Parses NEXT_PUBLIC_VITALS_SAMPLE_RATE. Anything outside 0..1 falls back to the default. */
export function parseSampleRate(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_VITALS_SAMPLE_RATE;
  const rate = Number(raw);
  return Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : DEFAULT_VITALS_SAMPLE_RATE;
}

export function shouldSample(rate: number, random: () => number = Math.random): boolean {
  if (!(rate > 0)) return false;
  if (rate >= 1) return true;
  return random() < rate;
}
