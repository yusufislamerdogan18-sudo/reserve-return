import { Horizon, Keypair } from "@stellar/stellar-sdk";
import { amountToStroops } from "./guard.ts";
import { DEFAULT_DUST } from "./types.ts";

export const MAINNET_HORIZON = "https://horizon.stellar.org";
export const DAY = 86_400;

export interface SponsoredAccount {
  id: string;
  sequence_time?: string;
  last_modified_time?: string | null;
  balances: { asset_type: string; balance: string }[];
}

export type Kind = "holds something" | "empty, recently active" | "empty and idle";

/** Same limits as the closing: XLM up to the dust limit, other assets exactly zero.
 * Last sign of life: the user's own last transaction, else the last change to the account.
 */
export function classify(account: SponsoredAccount, now: number, idleSeconds = 90 * DAY): Kind {
  if (account.balances.some((b) => amountToStroops(b.balance) > (b.asset_type === "native" ? DEFAULT_DUST : 0n))) return "holds something";
  const seen = account.sequence_time
    ? Number(account.sequence_time)
    : account.last_modified_time ? Date.parse(account.last_modified_time) / 1000 : 0;
  return now - seen >= idleSeconds ? "empty and idle" : "empty, recently active";
}

export interface Report { sponsor: string; reserves: number; lockedXlm: number; sampled: number; counts: Record<Kind, number> }

/**
 * Read-only look at a real sponsor. Horizon cannot count its accounts, so we
 * jump to random addresses and take a few accounts after each: an estimate.
 */
export async function sampleSponsor(server: Horizon.Server, sponsor: string, jumps = 40): Promise<Report> {
  const account = await server.loadAccount(sponsor);
  const seen = new Map<string, SponsoredAccount>();
  for (let i = 0; i < jumps; i++) {
    const page = await server.accounts().sponsor(sponsor).cursor(Keypair.random().publicKey()).limit(5).call();
    for (const record of page.records) if (record.id !== sponsor) seen.set(record.id, record as unknown as SponsoredAccount);
  }
  const counts: Record<Kind, number> = { "holds something": 0, "empty, recently active": 0, "empty and idle": 0 };
  const now = Date.now() / 1000;
  for (const record of seen.values()) counts[classify(record, now)]++;
  return { sponsor, reserves: account.num_sponsoring, lockedXlm: account.num_sponsoring * 0.5, sampled: seen.size, counts };
}
