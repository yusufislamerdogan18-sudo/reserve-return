import { Horizon, type Keypair, NotFoundError, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { nextClosing, prepareSubmission } from "./closing.ts";
import { explain } from "./explain.ts";
import { stroopsToAmount } from "./guard.ts";
import { latestLedger, submit, type Submission } from "./network.ts";
import { accountStatus, type AccountView, crumbTopUps, hasCrumbs, type Status } from "./status.ts";
import type { ClosingRecord, Policy } from "./types.ts";

export type SweepResult =
  | { account: string; action: "skipped"; status: Status }
  | { account: string; action: "gone" | "out-of-closings" }
  | { account: string; action: "submitted"; result: Submission };

/** App side, regularly: goes through the stored records one by one. An outage on one account does not stop the rest. */
export async function* sweep(
  server: Horizon.Server, records: Iterable<ClosingRecord> | AsyncIterable<ClosingRecord>, policy: Policy,
  keys: { sponsor: Keypair; guardIssuer: Keypair },
): AsyncGenerator<SweepResult | { account: string; action: "failed"; error: unknown }> {
  for await (const record of records) {
    try {
      yield await sweepOne(server, record, policy, keys);
    } catch (error) {
      yield { account: record.account, action: "failed", error };
    }
  }
}

/** Closes one account if it looks idle and empty. `force` skips the preview and lets the network decide. */
export async function sweepOne(
  server: Horizon.Server, record: ClosingRecord, policy: Policy,
  keys: { sponsor: Keypair; guardIssuer: Keypair }, options: { force?: boolean } = {},
): Promise<SweepResult> {
  let account: AccountView;
  try {
    account = (await server.loadAccount(record.account)) as unknown as AccountView;
  } catch (error) {
    if (error instanceof NotFoundError) return { account: record.account, action: "gone" };
    throw error;
  }
  const status = accountStatus(account, policy, Math.floor(Date.now() / 1000));
  if (status.state !== "ready" && !options.force) return { account: record.account, action: "skipped", status };
  const crumbs = hasCrumbs(account, policy);
  const closing = nextClosing(record, BigInt(account.sequence), policy, crumbs);
  if (!closing) return { account: record.account, action: "out-of-closings" };
  if (!options.force) {
    // A merge also needs the ledger the closing's sequence number was planned for to have passed.
    const ledgersLeft = Number(BigInt(closing.sequence) >> 32n) - await latestLedger(server);
    if (ledgersLeft >= 0) {
      return { account: record.account, action: "skipped", status: { state: "waiting", secondsLeft: (ledgersLeft + 1) * 5 } };
    }
  }
  if (crumbs) {
    const refused = await topUp(server, account, record.account, policy, keys.sponsor);
    if (refused) return { account: record.account, action: "skipped", status: { state: "in-use", reason: `has token crumbs, and the app could not add to them: ${refused}` } };
  }
  const tx = prepareSubmission(closing, keys.sponsor, keys.guardIssuer, policy.networkPassphrase);
  const result = await submit(server, tx);
  if (!result.accepted) result.reason = explain(result.codes, account);
  return { account: record.account, action: "submitted", result };
}

/** Brings token crumbs up to the exact amount the crumb closing sends back. Returns the reason if the network refuses. */
async function topUp(
  server: Horizon.Server, account: AccountView, address: string, policy: Policy, sponsor: Keypair,
): Promise<string | undefined> {
  const missing = crumbTopUps(account, policy);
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
  return answer.accepted ? undefined : JSON.stringify(answer.codes);
}
