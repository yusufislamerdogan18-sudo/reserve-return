import { Account, Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { buildClosing, CLOSINGS, SEQUENCE_GAP } from "./closing.ts";
import { hashHex } from "./network.ts";
import { buildJoin, buildOpening } from "./opening.ts";
import type { ClosingRecord, Policy } from "./types.ts";

export type Verdict = { ok: true; closing: number; crumbs: boolean } | { ok: false; reason: string };

/**
 * Both sides, before signing: does the opening do only what was agreed?
 *
 * An extra operation could add the app as a signer, a missing ledger limit could leave an account
 * whose closings do not fit, and a number near the maximum would leave the user no transactions.
 * So we rebuild the opening and accept no difference but the sponsor's sequence number and the time limit.
 *
 * `sequence`: only if the user already has the account, its sequence number now. The closings must
 * start above it; otherwise they would be valid before the user's transaction starts the idle time.
 */
export function verifyOpening(opening: Transaction, user: string, openedAt: bigint, policy: Policy, sequence?: string): boolean {
  const startOfLedger = openedAt > 0n && openedAt % (1n << 32n) === 0n;
  if (!startOfLedger || opening.source !== (sequence === undefined ? policy.sponsor : user)) return false;
  const before = new Account(opening.source, (BigInt(opening.sequence) - 1n).toString());
  if (sequence === undefined) return hashHex(opening) === hashHex(buildOpening(before, user, openedAt, policy, opening.timeBounds));
  return before.sequenceNumber() === sequence && openedAt > BigInt(opening.sequence)
    && hashHex(opening) === hashHex(buildJoin(before, openedAt, policy, opening.timeBounds));
}

/**
 * App side, before paying: is this envelope exactly the closing the policy promises?
 *
 * We rebuild the expected transaction and compare hashes, so any extra
 * operation, other destination or shorter idle time is refused.
 */
export function verifyClosing(xdr: string, user: string, openedAt: bigint, policy: Policy): Verdict {
  let tx: Transaction;
  try {
    const parsed = TransactionBuilder.fromXDR(xdr, policy.networkPassphrase);
    if (!(parsed instanceof Transaction)) return { ok: false, reason: "Expected a plain transaction" };
    tx = parsed;
  } catch {
    return { ok: false, reason: "Not a readable transaction" };
  }
  if (tx.source !== user) return { ok: false, reason: "Transaction is for another account" };
  const offset = BigInt(tx.sequence) - openedAt;
  if (offset <= 0n || offset % SEQUENCE_GAP !== 0n) return { ok: false, reason: "Unexpected sequence number" };
  const n = Number(offset / SEQUENCE_GAP);
  const crumbs = [false, true].find((c) => hashHex(buildClosing(user, openedAt, n, policy, c)) === hashHex(tx));
  if (crumbs === undefined) return { ok: false, reason: "Transaction does more, less or something other than the agreed closing" };
  // The network refuses a transaction with one signature too many, or with a wrong hint on the right one.
  const key = Keypair.fromPublicKey(user), [signed, ...others] = tx.signatures;
  if (!signed || others.length || String(signed.hint.value) !== String(key.signatureHint()) || !key.verify(tx.hash(), signed.signature)) {
    return { ok: false, reason: "The user did not sign this closing, or it carries more than their signature" };
  }
  return { ok: true, closing: n, crumbs };
}

/** App side: are all closings there, in order, for both kinds of account? Returns what is wrong, if anything. */
export function problemWith(record: ClosingRecord, policy: Policy): string | undefined {
  if (record.closings.length !== CLOSINGS || record.crumbClosings.length !== CLOSINGS) return `Closings are missing: expected ${CLOSINGS} of each kind`;
  for (const [crumbs, list] of [[false, record.closings], [true, record.crumbClosings]] as const) {
    for (const [i, xdr] of list.entries()) {
      const verdict = verifyClosing(xdr, record.account, BigInt(record.openedAt), policy);
      if (!verdict.ok) return verdict.reason;
      const same = !policy.tokens.some(({ dust }) => dust > 0n); // without token dust both kinds are identical
      if (verdict.closing !== i + 1 || (verdict.crumbs !== crumbs && !same)) return "Closings are in the wrong order";
    }
  }
}
