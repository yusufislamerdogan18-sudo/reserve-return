import { type Horizon, type Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { openedAccount } from "./accounts.ts";
import { nextClosing, prepareSubmission } from "./closing.ts";
import { explain } from "./explain.ts";
import { stroopsToAmount } from "./guard.ts";
import { findAccount, latestLedger, submit, type Submission } from "./network.ts";
import { accountStatus, crumbTopUps, hasCrumbs, sponsorProblem, type Status } from "./status.ts";
import type { ClosingRecord, Policy } from "./types.ts";

/** Which record a result is about: see `recordId`. */
type AboutRecord = Pick<ClosingRecord, "account" | "openedAt">;

export type SweepResult = AboutRecord & (
  /** In use, or too early: `status` tells how many seconds are left. */
  | { action: "skipped"; status: Status }
  /** Closed before, never opened, or replaced by newer closings. This record can do nothing any more, so it can be deleted. */
  | { action: "gone" }
  /** Every signature is used up or cancelled. The app cannot close this account any more, so the record can be deleted. */
  | { action: "out-of-closings" }
  /** Something is missing on the app's side. Nothing was sent and no closing was used up. */
  | { action: "app-not-ready"; reason: string }
  | { action: "submitted"; result: Submission });
/** An outage or a wrong setting. Nothing is known about this account; the next sweep looks again. */
export type SweepFailure = AboutRecord & { action: "failed"; error: unknown };

export interface SweepOptions {
  /** Things the network does not look at, such as `holdsContractToken`. A reason keeps the account open. */
  alsoCheck?: (account: string) => Promise<string | undefined>;
}

/** App side, regularly: goes through the stored records one by one. An outage on one account does not stop the rest. */
export async function* sweep(
  server: Horizon.Server, records: Iterable<ClosingRecord> | AsyncIterable<ClosingRecord>, policy: Policy,
  keys: { sponsor: Keypair; guardIssuer: Keypair }, options: SweepOptions = {},
): AsyncGenerator<SweepResult | SweepFailure> {
  for await (const record of records) {
    try {
      yield await sweepOne(server, record, policy, keys, options);
    } catch (error) {
      yield { account: record.account, openedAt: record.openedAt, action: "failed", error };
    }
  }
}

/**
 * Closes one account if it looks idle and empty. `force` skips the preview and lets the network decide.
 * Run one at a time per sponsor: topping up crumbs uses the sponsor's sequence number.
 */
export async function sweepOne(
  server: Horizon.Server, record: ClosingRecord, policy: Policy,
  keys: { sponsor: Keypair; guardIssuer: Keypair }, options: SweepOptions & { force?: boolean } = {},
): Promise<SweepResult> {
  const about: AboutRecord = { account: record.account, openedAt: record.openedAt };
  const waiting = (ledgersLeft: number): SweepResult =>
    ({ ...about, action: "skipped", status: { state: "waiting", secondsLeft: (ledgersLeft + 1) * 5 } });
  const account = await openedAccount(server, record);
  if (!account) {
    // The opening may still be on its way until its ledger limit has passed.
    const ledgersLeft = Number(BigInt(record.openedAt) >> 32n) - await latestLedger(server);
    if (ledgersLeft >= 0 || await openedAccount(server, record)) return waiting(Math.max(0, ledgersLeft));
    return { ...about, action: "gone" };
  }
  const crumbs = hasCrumbs(account, policy);
  const closing = nextClosing(record, BigInt(account.sequence), policy, crumbs);
  if (!closing) return { ...about, action: "out-of-closings" };
  const status = accountStatus(account, policy);
  if (status.state !== "ready" && !options.force) return { ...about, action: "skipped", status };
  if (!options.force) {
    // A merge also needs the ledger the closing's sequence number was planned for to have passed.
    const ledgersLeft = Number(BigInt(closing.sequence) >> 32n) - await latestLedger(server);
    if (ledgersLeft >= 0) return waiting(ledgersLeft);
    const reason = await options.alsoCheck?.(record.account);
    if (reason) return { ...about, action: "skipped", status: { state: "in-use", reason } };
  }
  const sponsor = await findAccount(server, policy.sponsor);
  const problem = sponsor ? sponsorProblem(sponsor, policy, account) : "The app's account does not exist";
  if (problem) return { ...about, action: "app-not-ready", reason: problem };
  if (crumbs) {
    const refused = await topUp(server, record.account, crumbTopUps(account, policy), policy, keys.sponsor);
    if (refused) return { ...about, action: "app-not-ready", reason: `The app could not top up the crumbs. ${refused}` };
  }
  const tx = prepareSubmission(closing, keys.sponsor, keys.guardIssuer, policy.networkPassphrase);
  const result = await submit(server, tx);
  if (!result.accepted) result.reason = explain(result.codes, await findAccount(server, record.account).catch(() => account) ?? account);
  return { ...about, action: "submitted", result };
}

/** Brings token crumbs up to the exact amount the crumb closing sends back. Returns the reason if the network refuses. */
async function topUp(
  server: Horizon.Server, address: string, missing: ReturnType<typeof crumbTopUps>, policy: Policy, sponsor: Keypair,
): Promise<string | undefined> {
  if (!missing.length) return undefined;
  const builder = new TransactionBuilder(await server.loadAccount(sponsor.publicKey()), {
    fee: "10000", networkPassphrase: policy.networkPassphrase,
  }).setTimeout(60);
  for (const { asset, stroops } of missing) {
    builder.addOperation(Operation.payment({ destination: address, asset, amount: stroopsToAmount(stroops) }));
  }
  const tx = builder.build();
  tx.sign(sponsor);
  const answer = await submit(server, tx);
  return answer.accepted ? undefined : answer.reason;
}
