import { Asset, type Horizon, Keypair } from "@stellar/stellar-sdk";
import { amountToStroops } from "./guard.ts";
import { canClose, type Signer } from "./status.ts";
import { DEFAULT_DUST } from "./types.ts";

export const MAINNET_HORIZON = "https://horizon.stellar.org";
export const DAY = 86_400;

export interface SponsoredAccount {
  id: string;
  sequence: string;
  sequence_time?: string;
  last_modified_time?: string | null;
  subentry_count: number;
  sponsor?: string;
  num_sponsored?: number;
  signers: Signer[];
  thresholds: { high_threshold: number };
  balances: { asset_type: string; balance: string; sponsor?: string }[];
}

/** If other keys are enough to close the account, whoever holds them does not need Reserve Return. */
export const noOtherKeyCanClose = ({ id, signers, thresholds }: SponsoredAccount): boolean =>
  !canClose(signers.filter(({ key }) => key !== id), thresholds);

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

export interface Report { sponsor: string; reserves: number; lockedXlm: number; sampled: number; counts: Record<Kind, number>; noOtherKey: number }

/** The public server drops a request now and then. */
async function patiently<T>(work: () => Promise<T>, retries = 2): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!retries) throw error;
    await new Promise((done) => setTimeout(done, 1000));
    return patiently(work, retries - 1);
  }
}

/** A few requests at a time: quick, and gentle with the public server. */
async function inBatches(times: number, work: () => Promise<void>): Promise<void> {
  for (let done = 0; done < times; done += 10) {
    await Promise.all(Array.from({ length: Math.min(10, times - done) }, () => patiently(work)));
  }
}

/**
 * Read-only look at a real sponsor. Horizon cannot count its accounts, so we
 * jump to random addresses and take a few accounts after each: an estimate.
 */
export async function sampleSponsor(server: Horizon.Server, sponsor: string, jumps = 40): Promise<Report> {
  const account = await server.loadAccount(sponsor);
  const seen = new Map<string, SponsoredAccount>();
  await inBatches(jumps, async () => {
    const page = await server.accounts().sponsor(sponsor).cursor(Keypair.random().publicKey()).limit(5).call();
    for (const record of page.records) if (record.id !== sponsor) seen.set(record.id, record as unknown as SponsoredAccount);
  });
  const counts: Record<Kind, number> = { "in use": 0, "empty, recently active": 0, "empty and idle": 0, "idle, token crumbs only": 0 };
  const now = Date.now() / 1000;
  for (const record of seen.values()) counts[classify(record, sponsor, now)]++;
  const noOtherKey = [...seen.values()].filter(noOtherKeyCanClose).length;
  return { sponsor, reserves: account.num_sponsoring, lockedXlm: account.num_sponsoring * 0.5, sampled: seen.size, counts, noOtherKey };
}

const USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
export interface NetworkReport {
  holders: number; sampled: number; unused: number; unusedXlm: number; error: number;
  /** The app that pays for most of the unused accounts, and its share of them. */
  largest: { sponsor: string; share: number };
  /** Those opened in the last 12 months: how many, from how many sponsor accounts in the sample, and the part of the largest app. */
  recent: { unused: number; sponsors: number; largestShare: number };
}

/** The ledger an account was opened in: Stellar takes the first sequence number from it. */
const openedIn = ({ sequence }: SponsoredAccount): number => Number(BigInt(sequence) >> 32n);

/** The ledger that closed a year ago. Ledgers do not take the same time all year, so we look at the clock and step closer. */
export async function ledgerAYearAgo(server: Horizon.Server): Promise<number> {
  const closedAt = async (ledger: number) => Date.parse((await patiently(() => server.ledgers().ledger(ledger).call()) as unknown as { closed_at: string }).closed_at) / 1000;
  const [last] = (await patiently(() => server.ledgers().order("desc").limit(1).call())).records;
  const goal = Date.parse(last!.closed_at) / 1000 - 365 * DAY;
  let ledger = last!.sequence;
  for (let off = 365 * DAY; Math.abs(off) > DAY / 24; off = await closedAt(ledger) - goal) ledger -= Math.round(off / 5.5);
  return ledger;
}

/**
 * Read-only estimate for all of mainnet: random accounts that can hold USDC, and how many of them an app
 * pays for, nobody has used for 90 days, hold at most crumbs, and no other key can close.
 */
export async function sampleNetwork(server: Horizon.Server, jumps = 200): Promise<NetworkReport> {
  const [usdc] = (await patiently(() => server.assets().forCode("USDC").forIssuer(USDC_ISSUER).call())).records;
  const holders = Object.values(usdc!.accounts).reduce((sum, count) => sum + count, 0);
  const yearAgo = await ledgerAYearAgo(server);
  const seen = new Map<string, SponsoredAccount>();
  await inBatches(jumps, async () => {
    const { records } = await server.accounts().forAsset(new Asset("USDC", USDC_ISSUER)).cursor(Keypair.random().publicKey()).limit(10).call();
    for (const record of records) seen.set(record.id, record as unknown as SponsoredAccount);
  });
  const now = Date.now() / 1000;
  const unused = [...seen.values()].filter((account) => account.sponsor && noOtherKeyCanClose(account)
    && ["empty and idle", "idle, token crumbs only"].includes(classify(account, account.sponsor, now)));
  const share = unused.length / seen.size, reserves = unused.reduce((sum, account) => sum + (account.num_sponsored ?? 0), 0);
  const perSponsor = new Map<string, number>();
  for (const { sponsor } of unused) perSponsor.set(sponsor!, (perSponsor.get(sponsor!) ?? 0) + 1);
  const [sponsor, theirs] = [...perSponsor].sort(([, a], [, b]) => b - a)[0] ?? ["none", 0];
  const recent = unused.filter((account) => openedIn(account) >= yearAgo);
  return {
    largest: { sponsor, share: theirs / Math.max(1, unused.length) },
    recent: {
      unused: (recent.length * holders) / seen.size, sponsors: new Set(recent.map((account) => account.sponsor)).size,
      largestShare: recent.filter((account) => account.sponsor === sponsor).length / Math.max(1, recent.length),
    },
    holders, sampled: seen.size, unused: share * holders, unusedXlm: (reserves * 0.5 * holders) / seen.size,
    error: 1.96 * Math.sqrt((share * (1 - share)) / seen.size) * holders,
  };
}
