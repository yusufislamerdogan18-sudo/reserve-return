import { Account, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { buildClosing, SEQUENCE_GAP } from "./closing.ts";
import { hashHex } from "./network.ts";
import { buildOpening } from "./opening.ts";
import type { Policy } from "./types.ts";

export type Verdict = { ok: true; closing: number } | { ok: false; reason: string };

const operationsOf = (tx: Transaction): string => {
  const envelope = tx.toEnvelope();
  return envelope.type === "envelopeTypeTx" ? envelope.v1.tx.operations.map((op) => op.toXDR("base64")).join() : "";
};

/**
 * User side, before signing: does the opening do only what was agreed?
 * An extra operation could, for example, add the app as a signer.
 */
export function verifyOpening(opening: Transaction, user: string, openedAt: bigint, policy: Policy): boolean {
  if (opening.source !== policy.sponsor) return false;
  const expected = buildOpening(new Account(policy.sponsor, "0"), user, openedAt, policy);
  return operationsOf(opening) === operationsOf(expected);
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
  const expected = buildClosing(user, openedAt, n, policy);
  return hashHex(expected) === hashHex(tx)
    ? { ok: true, closing: n }
    : { ok: false, reason: "Transaction does more, less or something other than the agreed closing" };
}
