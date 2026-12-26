import { Operation, type Transaction, TransactionBuilder, type TransactionSource, type Account } from "@stellar/stellar-sdk";
import type { Policy } from "./types.ts";

/** Ledgers (about 5 seconds each) the opening may take. Stellar cannot close the account before they pass. */
const OPENING_LEDGERS = 4;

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
 * The ledger limit makes a late opening fail instead of leaving an account
 * whose closings do not fit.
 */
export function buildOpening(
  sponsorAccount: Account, user: string, openedAt: bigint, policy: Policy,
  timebounds: { minTime: string | number; maxTime: string | number } = { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 30 },
): Transaction {
  const builder = new TransactionBuilder(sponsorAccount, {
    fee: "10000",
    networkPassphrase: policy.networkPassphrase,
    timebounds,
  })
    .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: user }))
    .addOperation(Operation.createAccount({ destination: user, startingBalance: "0" }));
  for (const { asset } of policy.tokens) {
    builder.addOperation(Operation.changeTrust({ asset, source: user }));
  }
  return builder
    .addOperation(Operation.endSponsoringFutureReserves({ source: user }))
    .addOperation(Operation.bumpSequence({ bumpTo: openedAt.toString(), source: user }))
    .setLedgerbounds(0, Number(openedAt >> 32n))
    .build();
}

/**
 * For an account the app opened earlier, without closings. The user's own transaction moves the account
 * to the planned sequence number. Only then are the closings valid, and the idle time starts at that moment.
 */
export function buildJoin(
  userAccount: TransactionSource, openedAt: bigint, policy: Policy,
  timebounds: { minTime: string | number; maxTime: string | number } = { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 30 },
): Transaction {
  return new TransactionBuilder(userAccount, { fee: "0", networkPassphrase: policy.networkPassphrase, timebounds })
    .addOperation(Operation.bumpSequence({ bumpTo: openedAt.toString() }))
    .setLedgerbounds(0, Number(openedAt >> 32n))
    .build();
}
