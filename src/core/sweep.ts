import { Horizon, type Keypair, NotFoundError } from "@stellar/stellar-sdk";
import { nextClosing, prepareSubmission } from "./closing.ts";
import { explain } from "./explain.ts";
import { latestLedger, submit, type Submission } from "./network.ts";
import { accountStatus, type AccountView, type Status } from "./status.ts";
import type { ClosingRecord, Policy } from "./types.ts";

export type SweepResult =
  | { account: string; action: "skipped"; status: Status }
  | { account: string; action: "gone" | "out-of-closings" }
  | { account: string; action: "submitted"; result: Submission };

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
  const status = accountStatus(account, { ...policy, trustlines: policy.assets.length }, Math.floor(Date.now() / 1000));
  if (status.state !== "ready" && !options.force) return { account: record.account, action: "skipped", status };
  const closing = nextClosing(record, BigInt(account.sequence), policy);
  if (!closing) return { account: record.account, action: "out-of-closings" };
  if (!options.force) {
    // A merge also needs the ledger the closing's sequence number was planned for to have passed.
    const ledgersLeft = Number(BigInt(closing.sequence) >> 32n) - await latestLedger(server);
    if (ledgersLeft >= 0) {
      return { account: record.account, action: "skipped", status: { state: "waiting", secondsLeft: (ledgersLeft + 1) * 5 } };
    }
  }
  const tx = prepareSubmission(closing, keys.sponsor, keys.guardIssuer, policy.networkPassphrase);
  const result = await submit(server, tx);
  if (!result.accepted) result.reason = explain(result.codes, account);
  return { account: record.account, action: "submitted", result };
}
