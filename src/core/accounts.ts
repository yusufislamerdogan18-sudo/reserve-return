import { Account, type Horizon, type Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { signClosings } from "./closing.ts";
import { findAccount, latestLedger, submit, type Submission } from "./network.ts";
import { buildOpening, planOpenedAt } from "./opening.ts";
import type { ClosingRecord, Policy } from "./types.ts";
import { problemWith, verifyOpening } from "./verify.ts";

/** App to user: the account opening, not signed by anybody yet. Good for about 20 seconds. */
export interface OpeningOffer { opening: string; openedAt: string }

/** User to app: the user's signature on that opening, and the signed closings. */
export interface OpeningReply { signature: string; record: ClosingRecord }

const read = (offer: OpeningOffer, policy: Policy): Transaction => {
  const tx = TransactionBuilder.fromXDR(offer.opening, policy.networkPassphrase);
  if (!(tx instanceof Transaction)) throw new Error("The opening is not a plain transaction");
  return tx;
};

/**
 * App side, step 1: prepares the opening for a new address. Nothing is paid yet.
 * Keep the offer on the server for step 3. One at a time per sponsor, up to the end of step 3, and no
 * other transaction of the sponsor in between: every opening takes the sponsor's next sequence number.
 */
export async function offerOpening(server: Horizon.Server, user: string, policy: Policy): Promise<OpeningOffer> {
  const [sponsor, ledger, taken] = await Promise.all([
    server.loadAccount(policy.sponsor), latestLedger(server), findAccount(server, user),
  ]);
  if (taken) throw new Error("This address already has an account");
  const openedAt = planOpenedAt(ledger);
  const source = new Account(policy.sponsor, sponsor.sequenceNumber());
  return { opening: buildOpening(source, user, openedAt, policy).toXDR(), openedAt: openedAt.toString() };
}

/** User side, step 2: checks the opening, then signs it together with the closings. The key stays on the device. */
export function acceptOpening(offer: OpeningOffer, user: Keypair, policy: Policy): OpeningReply {
  const opening = read(offer, policy);
  const openedAt = BigInt(offer.openedAt);
  if (!verifyOpening(opening, user.publicKey(), openedAt, policy)) throw new Error("The opening is not what was agreed");
  return { signature: opening.getKeypairSignature(user), record: signClosings(user, openedAt, policy) };
}

/**
 * App side, step 3: checks the closings, stores them, then pays for the account.
 *
 * `offer` is the copy the server kept, never one that came back from the user.
 * `save` runs only for closings the owner of a still unused address signed, so nobody can
 * overwrite another user's record. If this throws after `save`, ask `openingLanded` what happened.
 */
export async function openAccount(
  server: Horizon.Server, offer: OpeningOffer, reply: OpeningReply, policy: Policy,
  { sponsor, save }: { sponsor: Keypair; save: (record: ClosingRecord) => unknown },
): Promise<Submission> {
  if (reply.record.openedAt !== offer.openedAt) throw new Error("The closings are for another opening");
  const opening = read(offer, policy);
  if (!verifyOpening(opening, reply.record.account, BigInt(offer.openedAt), policy)) throw new Error("The closings are for another account");
  const problem = problemWith(reply.record, policy);
  if (problem) throw new Error(problem);
  opening.addSignature(reply.record.account, reply.signature); // throws if it is not the user's
  opening.sign(sponsor);
  if (await findAccount(server, reply.record.account)) throw new Error("This address already has an account");
  await save(reply.record);
  return submit(server, opening);
}

/** The account this record can close. Undefined: not opened yet, closed, or the address was opened in some other way. */
export async function openedAccount(server: Horizon.Server, record: ClosingRecord): Promise<Horizon.AccountResponse | undefined> {
  const account = await findAccount(server, record.account);
  return account && BigInt(account.sequence) >= BigInt(record.openedAt) ? account : undefined;
}

/** After a lost reply: waits until the opening shows up or can no longer land (its ledger limit). */
export async function openingLanded(server: Horizon.Server, record: ClosingRecord): Promise<boolean> {
  const lastLedger = Number(BigInt(record.openedAt) >> 32n);
  for (;;) {
    const ledger = await latestLedger(server); // read before the account, so a late opening is not missed
    if (await openedAccount(server, record)) return true;
    if (ledger > lastLedger) return false;
    await new Promise((done) => setTimeout(done, 1000));
  }
}
