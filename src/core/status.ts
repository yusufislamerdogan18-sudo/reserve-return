import { amountToStroops } from "./guard.ts";
import type { AppToken, Policy } from "./types.ts";

/** The part of a Horizon account we need. Kept small so tests need no network. */
export interface AccountView {
  sequence: string;
  /** Unix seconds of the last transaction the user sent. Missing means never. */
  sequence_time?: string;
  subentry_count: number;
  balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[];
}

export type Status =
  /** `crumbs`: a token balance within its dust limit is left, so the crumb closing is needed. */
  | { state: "ready"; crumbs: boolean }
  | { state: "waiting"; secondsLeft: number }
  | { state: "in-use"; reason: string };

const balanceOf = (account: AccountView, { asset }: AppToken): bigint => amountToStroops(
  account.balances.find((b) => b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer())?.balance ?? "0",
);

/** True if some app token is left, and no more of any than its dust limit. */
export function hasCrumbs(account: AccountView, policy: Policy): boolean {
  return policy.tokens.some((token) => balanceOf(account, token) > 0n)
    && policy.tokens.every((token) => balanceOf(account, token) <= token.dust);
}

/** What the app has to add so that each balance is exactly its dust limit. */
export const crumbTopUps = (account: AccountView, policy: Policy) => policy.tokens
  .map((token) => ({ asset: token.asset, stroops: token.dust - balanceOf(account, token) }))
  .filter(({ stroops }) => stroops > 0n);

/**
 * Off-chain preview of what the network will answer. It exists to avoid wasting
 * a signed closing; the network's own check is what protects the user.
 */
export function accountStatus(account: AccountView, policy: Policy, now: number): Status {
  const limit = (b: AccountView["balances"][number]) => b.asset_type === "native" ? policy.dustStroops
    : policy.tokens.find(({ asset }) => asset.getCode() === b.asset_code && asset.getIssuer() === b.asset_issuer)?.dust ?? 0n;
  const held = account.balances.find((b) => amountToStroops(b.balance) > limit(b));
  if (held) {
    return { state: "in-use", reason: `holds ${held.balance} ${held.asset_type === "native" ? "XLM" : held.asset_code ?? "pool shares"}` };
  }
  if (account.subentry_count !== policy.tokens.length) {
    return { state: "in-use", reason: "has entries the app did not open, or closed one it did" };
  }
  const secondsLeft = Number(account.sequence_time ?? 0) + policy.idleSeconds - now;
  return secondsLeft > 0 ? { state: "waiting", secondsLeft } : { state: "ready", crumbs: hasCrumbs(account, policy) };
}
