import { amountToStroops } from "./guard.ts";
import type { AppToken, Policy } from "./types.ts";

export interface Signer { key: string; weight: number }

/** Can these signers together close the account? Stellar asks for the high threshold, and always for one signature. */
export const canClose = (signers: Signer[], thresholds: { high_threshold: number }): boolean =>
  signers.reduce((sum, { weight }) => sum + weight, 0) >= Math.max(1, thresholds.high_threshold);

/** The part of a Horizon account we need. Kept small so tests need no network. */
export interface AccountView {
  id?: string;
  sequence: string;
  /** Unix seconds of the last transaction the user sent. Missing means never. */
  sequence_time?: string;
  subentry_count: number;
  num_sponsoring?: number;
  num_sponsored?: number;
  flags?: { auth_immutable: boolean };
  signers?: Signer[];
  thresholds?: { high_threshold: number };
  balances: {
    asset_type: string; asset_code?: string; asset_issuer?: string; balance: string;
    limit?: string; buying_liabilities?: string; selling_liabilities?: string;
    /** False if the token's issuer froze this trustline. */
    is_authorized?: boolean;
  }[];
}

export type Status =
  /** `crumbs`: a token balance within its dust limit is left, so the crumb closing is needed. */
  | { state: "ready"; crumbs: boolean }
  | { state: "waiting"; secondsLeft: number }
  | { state: "in-use"; reason: string };

const lineOf = (account: AccountView, { asset }: AppToken) =>
  account.balances.find((b) => b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer());
const balanceOf = (account: AccountView, token: AppToken): bigint => amountToStroops(lineOf(account, token)?.balance ?? "0");

/** True if the account's entries are the trustlines of the policy, all of them and nothing else. Only then a closing can work. */
export const hasOnlyAppLines = (account: AccountView, policy: Policy): boolean =>
  account.subentry_count === policy.tokens.length && policy.tokens.every((token) => lineOf(account, token));

/** True if some app token is left, and no more of any than its dust limit. */
export function hasCrumbs(account: AccountView, policy: Policy): boolean {
  return policy.tokens.some((token) => balanceOf(account, token) > 0n)
    && policy.tokens.every((token) => balanceOf(account, token) <= token.dust);
}

/** Crumbs go back as a payment of exactly the dust limit, so the trustline must be able to take and send that much. */
const blockedCrumbs = (account: AccountView, policy: Policy): AppToken | undefined => policy.tokens.find((token) => {
  const line = lineOf(account, token);
  return token.dust > 0n && line && (line.is_authorized === false || (line.limit && amountToStroops(line.limit) < token.dust));
});

/** What the app has to add so that each balance is exactly its dust limit. */
export const crumbTopUps = (account: AccountView, policy: Policy) => policy.tokens
  .map((token) => ({ asset: token.asset, stroops: token.dust - balanceOf(account, token) }))
  .filter(({ stroops }) => stroops > 0n);

/**
 * Off-chain preview of what the network will answer. It exists to avoid wasting
 * a signed closing; the network's own check is what protects the user.
 */
export function accountStatus(account: AccountView, policy: Policy, nowSeconds = Math.floor(Date.now() / 1000)): Status {
  const limit = (b: AccountView["balances"][number]) => b.asset_type === "native" ? policy.dustStroops
    : policy.tokens.find(({ asset }) => asset.getCode() === b.asset_code && asset.getIssuer() === b.asset_issuer)?.dust ?? 0n;
  const held = account.balances.find((b) => amountToStroops(b.balance) > limit(b));
  if (held) {
    return { state: "in-use", reason: `holds ${held.balance} ${held.asset_type === "native" ? "XLM" : held.asset_code ?? "pool shares"}` };
  }
  if (!hasOnlyAppLines(account, policy)) {
    return { state: "in-use", reason: "has entries the app did not open, or closed one it did" };
  }
  if (account.signers && account.thresholds && !canClose(account.signers.filter(({ key }) => key === account.id), account.thresholds)) {
    return { state: "in-use", reason: "needs more than the user's own key" };
  }
  if (account.flags?.auth_immutable) return { state: "in-use", reason: "was made immutable by the user, so Stellar never closes it" };
  const crumbs = hasCrumbs(account, policy), blocked = crumbs && blockedCrumbs(account, policy);
  if (blocked) {
    return { state: "in-use", reason: `has crumbs, and its ${blocked.asset.getCode()} trustline is frozen or has a limit too low to send them back` };
  }
  const secondsLeft = Number(account.sequence_time ?? 0) + policy.idleSeconds - nowSeconds;
  return secondsLeft > 0 ? { state: "waiting", secondsLeft } : { state: "ready", crumbs };
}

const RESERVE = 5_000_000n; // 0.5 XLM per entry
/** While a closing runs, the sponsor pays the reserve of the guard trustline and its offer. */
const SPARE_XLM = 2n * RESERVE + 500_000n; // and some fees

/**
 * Is the app's own account ready to close accounts? A closing that fails because the app is
 * short of something uses up one of the user's signatures, so we look before sending.
 */
export function sponsorProblem(sponsor: AccountView, policy: Policy, account?: AccountView): string | undefined {
  const xlm = sponsor.balances.find((b) => b.asset_type === "native");
  const entries = BigInt(2 + sponsor.subentry_count + (sponsor.num_sponsoring ?? 0) - (sponsor.num_sponsored ?? 0));
  const spare = amountToStroops(xlm?.balance ?? "0") - amountToStroops(xlm?.selling_liabilities ?? "0") - entries * RESERVE;
  if (spare < SPARE_XLM) return "The app's account needs about 1 spare XLM to run a closing";
  if (!account || !hasCrumbs(account, policy)) return undefined;
  for (const token of policy.tokens) {
    if (token.dust === 0n || token.asset.getIssuer() === policy.sponsor) continue;
    const code = token.asset.getCode(), line = lineOf(sponsor, token);
    if (!line) return `The app's account has no ${code} trustline, so it cannot take crumbs`;
    if (line.is_authorized === false) return `The app's ${code} trustline is frozen by the token's issuer`;
    const topUp = token.dust - balanceOf(account, token);
    const held = amountToStroops(line.balance);
    if (held - amountToStroops(line.selling_liabilities ?? "0") < topUp) return `The app's account needs a little ${code} to top up crumbs`;
    const room = amountToStroops(line.limit ?? "0") - amountToStroops(line.buying_liabilities ?? "0") - held;
    if (room + topUp < token.dust) return `The app's ${code} trustline is full`;
  }
}
