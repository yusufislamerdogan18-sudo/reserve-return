/**
 * The guard is an offer that only fits an account holding almost no XLM.
 *
 * Stellar rejects an offer when `balance + XLM the offer would buy` exceeds the
 * int64 maximum. An offer buying `INT64_MAX - dust` at price 1 therefore makes
 * the network answer `op_line_full` as soon as the balance is above `dust`.
 *
 * Why not zero? Spammers send 0.0000001 XLM to idle mainnet accounts, and a
 * zero limit would let one such payment block a closing forever.
 */
export const INT64_MAX = 9223372036854775807n;
const STROOPS_PER_UNIT = 10_000_000n;

export function guardAmount(dustStroops: bigint): string {
  if (dustStroops < 0n || dustStroops >= STROOPS_PER_UNIT) throw new Error("Dust limit must be from 0 to below 1 XLM");
  return stroopsToAmount(INT64_MAX - dustStroops);
}

export function stroopsToAmount(stroops: bigint): string {
  const digits = stroops.toString().padStart(8, "0");
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`;
}

/** Horizon amounts always carry seven decimals. */
export const amountToStroops = (amount: string): bigint => {
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(fraction.padEnd(7, "0"));
};
