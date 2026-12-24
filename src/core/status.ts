import { amountToStroops } from "./guard.ts";

/** The part of a Horizon account we need. Kept small so tests need no network. */
export interface AccountView {
  sequence: string;
  /** Unix seconds of the last transaction the user sent. Missing means never. */
  sequence_time?: string;
  subentry_count: number;
  balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[];
}

export type Status =
  | { state: "ready" }
  | { state: "waiting"; secondsLeft: number }
  | { state: "in-use"; reason: string };

/**
 * Off-chain preview of what the network will answer. It exists to avoid wasting
 * a signed closing; the network's own check is what protects the user.
 */
export function accountStatus(
  account: AccountView, rules: { trustlines: number; idleSeconds: number; dustStroops: bigint }, now: number,
): Status {
  const held = account.balances.find((b) => amountToStroops(b.balance) > (b.asset_type === "native" ? rules.dustStroops : 0n));
  if (held) {
    return { state: "in-use", reason: `holds ${held.balance} ${held.asset_type === "native" ? "XLM" : held.asset_code ?? "pool shares"}` };
  }
  if (account.subentry_count !== rules.trustlines) {
    return { state: "in-use", reason: "has entries the app did not open, or closed one it did" };
  }
  const secondsLeft = Number(account.sequence_time ?? 0) + rules.idleSeconds - now;
  return secondsLeft > 0 ? { state: "waiting", secondsLeft } : { state: "ready" };
}
