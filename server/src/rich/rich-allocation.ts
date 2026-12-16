export const RICH_ALLOCATION_MAX_ITEMS = 20;

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Largest-remainder allocation of whole units. All intermediate products
 * and remainders are exact even when valid input integers multiply past 2^53. */
export function richAllocateWhole(args: readonly unknown[], charge: () => void): number[] | null {
  const [total, weights] = args;
  if (args.length !== 2 || !whole(total) || !Array.isArray(weights) ||
      weights.length < 1 || weights.length > RICH_ALLOCATION_MAX_ITEMS) return null;
  let weightSum = 0n;
  const integerWeights: bigint[] = [];
  for (const weight of weights) {
    charge();
    if (!whole(weight)) return null;
    const integer = BigInt(weight);
    integerWeights.push(integer);
    weightSum += integer;
  }
  if (weightSum === 0n) return null;

  const totalUnits = BigInt(total);
  let allocated = 0n;
  const units: number[] = [];
  const rank: { index: number; remainder: bigint }[] = [];
  for (let i = 0; i < integerWeights.length; i++) {
    charge();
    const numerator = totalUnits * integerWeights[i];
    const base = numerator / weightSum;
    const remainder = numerator % weightSum;
    // Individual allocations cannot exceed the non-negative safe total.
    units.push(Number(base));
    allocated += base;
    if (remainder > 0n) rank.push({ index: i, remainder });
  }
  const leftover = Number(totalUnits - allocated);
  if (leftover === 0) return units;
  rank.sort((a, b) => {
    charge();
    if (a.remainder === b.remainder) return a.index - b.index;
    return a.remainder > b.remainder ? -1 : 1;
  });
  for (let i = 0; i < leftover; i++) {
    charge();
    units[rank[i].index]++;
  }
  return units;
}
