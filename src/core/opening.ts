import { Operation, type Transaction, TransactionBuilder, type Account } from "@stellar/stellar-sdk";
import type { Policy } from "./types.ts";

/** Ledgers (about 5 seconds each) the opening may take before its closings no longer fit. */
const OPENING_LEDGERS = 8;

/**
 * Picks the sequence number the new account will have. Knowing it in advance
 * lets the user sign the closings before the sponsor pays for anything.
 * New accounts start at `ledger << 32`, so we aim a few ledgers ahead.
 */
export const planOpenedAt = (latestLedger: number): bigint => BigInt(latestLedger + OPENING_LEDGERS) << 32n;

/**
 * Opens a user account that holds no XLM: the sponsor pays every reserve.
 *
 * The final BumpSequence sets the planned sequence number and starts the idle
 * clock: the network treats an account that never sent a transaction as idle.
 */
export function buildOpening(sponsorAccount: Account, user: string, openedAt: bigint, policy: Policy): Transaction {
  const builder = new TransactionBuilder(sponsorAccount, {
    fee: "10000",
    networkPassphrase: policy.networkPassphrase,
  })
    .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: user }))
    .addOperation(Operation.createAccount({ destination: user, startingBalance: "0" }));
  for (const asset of policy.assets) {
    builder.addOperation(Operation.changeTrust({ asset, source: user }));
  }
  return builder
    .addOperation(Operation.endSponsoringFutureReserves({ source: user }))
    .addOperation(Operation.bumpSequence({ bumpTo: openedAt.toString(), source: user }))
    .setTimeout(30)
    .build();
}
