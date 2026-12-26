import {
  Account, Asset, BASE_FEE, type FeeBumpTransaction, type Keypair, Operation, type Transaction, TransactionBuilder,
  type TransactionSource, type xdr,
} from "@stellar/stellar-sdk";
import { guardAmount, stroopsToAmount } from "./guard.ts";
import type { ClosingRecord, Policy } from "./types.ts";

/** Room left for the user's own transactions between two closings. */
export const SEQUENCE_GAP = 1_000_000n;
/** A closing the network rejects is used up, so the user signs a few. */
export const CLOSINGS = 3;

/** Place of the guard offer among a closing's operations. Its answer is about the user's XLM. */
export const GUARD_OFFER = 4;

export const guardAsset = (policy: Policy): Asset => new Asset("GUARD", policy.guardIssuer);

/**
 * Builds the n-th closing transaction (n starts at 1).
 *
 * It is valid while the account's sequence is at least `openedAt`, so ordinary
 * use does not break it, and only after `idleSeconds` without a user transaction.
 *
 * With `crumbs` it first pays each token's dust limit to the sponsor. A payment has a fixed
 * amount, so the app tops the balance up to exactly that limit beforehand. An account
 * that holds more than the limit still has a balance after the payment and stays open.
 */
export function buildClosing(user: string, openedAt: bigint, n: number, policy: Policy, crumbs = false): Transaction {
  if (!Number.isInteger(n) || n < 1) throw new Error("Closing number starts at 1");
  const guard = guardAsset(policy);
  const amount = guardAmount(policy.dustStroops);
  const source = policy.guardIssuer;
  const sequence = openedAt + SEQUENCE_GAP * BigInt(n);

  const builder = new TransactionBuilder(new Account(user, (sequence - 1n).toString()), {
    fee: "0", // the sponsor pays through a fee bump
    networkPassphrase: policy.networkPassphrase,
    timebounds: { minTime: 0, maxTime: 0 },
  })
    .setMinAccountSequence(openedAt.toString())
    .setMinAccountSequenceAge(BigInt(policy.idleSeconds))
    // 1. Guard: fails with op_line_full if the account holds more XLM than the dust limit.
    .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: user, source: policy.sponsor }))
    .addOperation(Operation.changeTrust({ asset: guard }))
    .addOperation(Operation.setTrustLineFlags({ trustor: user, asset: guard, flags: { authorized: true }, source }))
    .addOperation(Operation.payment({ destination: user, asset: guard, amount, source }))
    .addOperation(Operation.manageSellOffer({
      selling: guard, buying: Asset.native(), amount, price: { n: 1, d: 1 },
    }))
    .addOperation(Operation.endSponsoringFutureReserves({}))
    // 2. Clean up: revoking authorization deletes the offer.
    .addOperation(Operation.setTrustLineFlags({ trustor: user, asset: guard, flags: { authorized: false }, source }))
    .addOperation(Operation.setTrustLineFlags({ trustor: user, asset: guard, flags: { authorized: true }, source }))
    .addOperation(Operation.payment({ destination: policy.guardIssuer, asset: guard, amount }))
    .addOperation(Operation.changeTrust({ asset: guard, limit: "0" }));
  // 3. A trustline with a balance cannot be removed: op_invalid_limit.
  for (const { asset, dust } of policy.tokens) {
    if (crumbs && dust > 0n) {
      builder.addOperation(Operation.payment({ destination: policy.sponsor, asset, amount: stroopsToAmount(dust) }));
    }
    builder.addOperation(Operation.changeTrust({ asset, limit: "0" }));
  }
  // 4. Any other trustline, offer or data entry blocks the merge: op_has_sub_entries.
  return builder.addOperation(Operation.accountMerge({ destination: policy.sponsor })).build();
}

/** User side: sign the closings once, together with the opening. */
export function signClosings(user: Keypair, openedAt: bigint, policy: Policy): ClosingRecord {
  const sign = (crumbs: boolean) => Array.from({ length: CLOSINGS }, (_, i) => {
    const tx = buildClosing(user.publicKey(), openedAt, i + 1, policy, crumbs);
    tx.sign(user);
    return tx.toXDR();
  });
  return { account: user.publicKey(), openedAt: openedAt.toString(), closings: sign(false), crumbClosings: sign(true) };
}

/**
 * The key to store a record under. An address that was closed and opened again has an old and a new
 * record for a while. With the address alone as the key, deleting the old one could hit the new one.
 */
export const recordId = ({ account, openedAt }: Pick<ClosingRecord, "account" | "openedAt">): string => `${account}-${openedAt}`;

/** The first signed closing the account's current sequence has not passed. */
export function nextClosing(record: ClosingRecord, sequence: bigint, policy: Policy, crumbs = false): Transaction | undefined {
  return (crumbs ? record.crumbClosings : record.closings)
    .map((xdr) => TransactionBuilder.fromXDR(xdr, policy.networkPassphrase) as Transaction)
    .find((tx) => BigInt(tx.sequence) > sequence);
}

/** The most the app pays per operation, in stroops: about 0.015 XLM for a closing. The network takes only what the ledger costs. */
export const MAX_FEE = "10000";

/** App side: add the sponsor and guard signatures and pay the fee. */
export function prepareSubmission(
  closing: Transaction, sponsor: Keypair, guardIssuer: Keypair, networkPassphrase: string,
): FeeBumpTransaction {
  closing.sign(sponsor, guardIssuer);
  const outer = TransactionBuilder.buildFeeBumpTransaction(sponsor, MAX_FEE, closing, networkPassphrase);
  outer.sign(sponsor);
  return outer;
}

/**
 * The network counts a transaction as use only if its source is the user's account. If the app sends
 * a payment for the user inside its own transaction, this extra operation restarts the idle time too.
 */
export const usedNow = (user: string): xdr.Operation => Operation.bumpSequence({ source: user, bumpTo: "0" });

/** User side: one ordinary transaction that cancels every signed closing. An app can pay for it with a fee bump. */
export function buildOptOut(userAccount: TransactionSource, record: ClosingRecord, policy: Policy): Transaction {
  const last = BigInt(record.openedAt) + SEQUENCE_GAP * BigInt(record.closings.length);
  return new TransactionBuilder(userAccount, { fee: BASE_FEE, networkPassphrase: policy.networkPassphrase })
    .addOperation(Operation.bumpSequence({ bumpTo: last.toString() }))
    .setTimeout(120)
    .build();
}
