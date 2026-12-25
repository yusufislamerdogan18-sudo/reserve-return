import { Horizon, Keypair } from "@stellar/stellar-sdk";
import { amountToStroops } from "./guard.ts";
import { DEFAULT_DUST } from "./types.ts";

export const MAINNET_HORIZON = "https://horizon.stellar.org";
export const DAY = 86_400;

export interface SponsoredAccount {
  id: string;
  sequence_time?: string;
  last_modified_time?: string | null;
  subentry_count: number;
  signers: unknown[];
  balances: { asset_type: string; balance: string; sponsor?: string }[];
}

export type Kind = "in use" | "empty, recently active" | "empty and idle" | "idle, token crumbs only";

/**
 * Same limits as the closing: XLM and tokens up to 0.01. Token crumbs are counted apart,
 * because each app picks its own limit per token.
 * Nothing else may be left: no trustline, offer or data entry beyond the trustlines this sponsor pays for.
 * Last sign of life: the user's own last transaction, else the last change to the account.
 */
export function classify(account: SponsoredAccount, sponsor: string, now: number, idleSeconds = 90 * DAY): Kind {
  if (account.balances.some((b) => amountToStroops(b.balance) > DEFAULT_DUST)) return "in use";
  const entries = account.subentry_count - (account.signers.length - 1); // the account's own key is not an entry
  if (entries !== account.balances.filter((b) => b.asset_type !== "native" && b.sponsor === sponsor).length) return "in use";
  const seen = account.sequence_time
    ? Number(account.sequence_time)
    : account.last_modified_time ? Date.parse(account.last_modified_time) / 1000 : 0;
  if (now - seen < idleSeconds) return "empty, recently active";
  const crumbs = account.balances.some((b) => b.asset_type !== "native" && amountToStroops(b.balance) > 0n);
  return crumbs ? "idle, token crumbs only" : "empty and idle";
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
  const counts: Record<Kind, number> = { "in use": 0, "empty, recently active": 0, "empty and idle": 0, "idle, token crumbs only": 0 };
  const now = Date.now() / 1000;
  for (const record of seen.values()) counts[classify(record, sponsor, now)]++;
  return { sponsor, reserves: account.num_sponsoring, lockedXlm: account.num_sponsoring * 0.5, sampled: seen.size, counts };
}
