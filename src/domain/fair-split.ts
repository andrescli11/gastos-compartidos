/** How the amounts were settled: nothing to round, rounded for everyone, or by one. */
export type Rounding = "exact" | "rounded" | "payer" | "spread";
type Person = { id: string; weight: bigint };
type Group = { size: number; weight: bigint; payer: boolean };
type Plan = { worst: bigint; squares: bigint; amounts: bigint[] };

const gcd = (one: bigint, other: bigint): bigint =>
  other ? gcd(other, one % other) : one;
const sum = (values: bigint[]) => values.reduce((all, one) => all + one, 0n);
const better = (one: Plan, other: Plan | undefined) =>
  !other ||
  one.worst < other.worst ||
  (one.worst === other.worst && one.squares < other.squares);

/** The furthest that rounding can take anybody from what they had, in cents. */
export const roundingLimit = (people: number) => Math.max(10, people);

/** Divides without losing a cent: whoever is closest to the next one gets it. */
export function apportion(total: bigint, weights: bigint[]) {
  const whole = sum(weights);
  const parts = weights.map((weight) => (total * weight) / whole);
  let left = total - sum(parts);
  const order = weights
    .map((weight, index) => ({ index, rest: (total * weight) % whole }))
    .sort((a, b) =>
      a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1,
    );
  for (const { index } of order) {
    if (!left) break;
    parts[index] += 1n;
    left -= 1n;
  }
  return parts;
}
/**
 * One amount per group, multiples of `step` that add up to the total and stay
 * within `limit` cents; whoever had less never pays more. The closest one.
 */
function settle(
  total: bigint,
  whole: bigint,
  groups: Group[],
  step: bigint,
  limit: bigint,
): bigint[] | null {
  let plans = new Map<string, { left: bigint; top: bigint; plan: Plan }>([
    [
      "",
      { left: total, top: 0n, plan: { worst: 0n, squares: 0n, amounts: [] } },
    ],
  ]);
  for (const { size, weight, payer } of groups) {
    const exact = total * weight;
    const next: typeof plans = new Map();
    const first = (exact - limit * whole) / whole / step;
    for (
      let amount = (first > 0n ? first : 1n) * step;
      amount * whole <= exact + limit * whole;
      amount += step
    ) {
      const off = amount * whole - exact;
      const away = off < 0n ? -off : off;
      if (away > limit * whole) continue;
      for (const { left, top, plan } of plans.values()) {
        const rest = left - amount * BigInt(size);
        if (rest < 0n || (!payer && amount < top)) continue;
        const highest = payer ? top : amount;
        const key = `${rest}/${highest}`;
        const made = {
          worst: away > plan.worst ? away : plan.worst,
          squares: plan.squares + away * away * BigInt(size),
          amounts: [...plan.amounts, amount],
        };
        if (better(made, next.get(key)?.plan))
          next.set(key, { left: rest, top: highest, plan: made });
      }
    }
    plans = next;
  }
  let best: Plan | undefined;
  for (const { left, plan } of plans.values())
    if (!left && better(plan, best)) best = plan;
  return best?.amounts ?? null;
}
/**
 * Whoever had the same pays the same, and the parts add up to the total:
 * 1. in tens of cents, moving nobody more than ten cents;
 * 2. to the cent;
 * 3. to the cent, with the difference on whoever paid the bill.
 * When not even that is possible, the cents left over are spread (ADR045).
 */
export function fairSplit(
  total: bigint,
  people: Person[],
  payerId?: string,
): { amounts: bigint[]; how: Rounding } {
  const whole = sum(people.map((person) => person.weight));
  const exact = people.map((person) => total * person.weight);
  if (exact.every((value) => value % whole === 0n))
    return { amounts: exact.map((value) => value / whole), how: "exact" };
  const attempt = (step: bigint, limits: bigint[], apart?: string) => {
    const groups: Group[] = [];
    const place = new Map<string, Group>();
    for (const { id, weight } of people) {
      const payer = id === apart;
      const found = groups.find(
        (group) => !payer && !group.payer && group.weight === weight,
      );
      const group = found ?? { size: 0, weight, payer };
      if (!found) groups.push(group);
      group.size += 1;
      place.set(id, group);
    }
    if (
      total %
      (step * groups.reduce((all, g) => gcd(all, BigInt(g.size)), 0n))
    )
      return null;
    groups.sort((a, b) =>
      a.weight === b.weight ? 0 : a.weight < b.weight ? -1 : 1,
    );
    for (const limit of limits) {
      const found = settle(total, whole, groups, step, limit);
      if (found)
        return people.map(({ id }) => found[groups.indexOf(place.get(id)!)]);
    }
    return null;
  };
  const upTo = (count: number) =>
    Array.from({ length: count }, (_, index) => BigInt(index + 1));
  const rounded = attempt(10n, [10n]) ?? attempt(1n, upTo(10));
  if (rounded) return { amounts: rounded, how: "rounded" };
  const paid = people.some((person) => person.id === payerId)
    ? attempt(1n, upTo(roundingLimit(people.length)), payerId)
    : null;
  if (paid) return { amounts: paid, how: "payer" };
  return {
    amounts: apportion(
      total,
      people.map((person) => person.weight),
    ),
    how: "spread",
  };
}
