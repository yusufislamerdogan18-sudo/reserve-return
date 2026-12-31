import { Account, type Horizon, type Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { MAX_FEE, signClosings } from "./closing.ts";
import { explain } from "./explain.ts";
import { findAccount, latestLedger, submit, type Submission } from "./network.ts";
import { buildJoin, buildOpening, planOpenedAt } from "./opening.ts";
import { hasOnlyAppLines } from "./status.ts";
import type { ClosingRecord, Policy } from "./types.ts";
import { problemWith, verifyOpening } from "./verify.ts";

/**
 * App to user: the account opening, not signed by anybody yet. Good for about 20 seconds.
 * If the app already pays for this address, `opening` is a transaction of the user that brings the account in.
 */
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
 * An account the app opened earlier can join the same way; that takes no sequence number of the sponsor.
 */
export async function offerOpening(server: Horizon.Server, user: string, policy: Policy): Promise<OpeningOffer> {
  const [sponsor, ledger, taken] = await Promise.all([
    server.loadAccount(policy.sponsor), latestLedger(server), findAccount(server, user),
  ]);
  const openedAt = planOpenedAt(ledger);
  if (taken) {
    if (taken.sponsor !== policy.sponsor) throw new Error("This address already has an account, and the app does not pay for it");
    if (!hasOnlyAppLines(taken, policy)) throw new Error("This account cannot join: its entries are not exactly the trustlines of the policy");
    return { opening: buildJoin(new Account(user, taken.sequence), openedAt, policy).toXDR(), openedAt: openedAt.toString() };
  }
  const source = new Account(policy.sponsor, sponsor.sequenceNumber());
  return { opening: buildOpening(source, user, openedAt, policy).toXDR(), openedAt: openedAt.toString() };
}

/** User side: where the account stands, read by the phone itself. Undefined if the address has no account yet. */
export const currentSequence = async (server: Horizon.Server, user: string): Promise<string | undefined> =>
  (await findAccount(server, user))?.sequence;

/**
 * User side, step 2: checks the opening, then signs it together with the closings. The key stays on the device.
 *
 * `sequence` is what `currentSequence` returned on the phone. Never take it from the app's server: a dishonest one could
 * call an existing account new, and get closings that are valid before the idle time starts.
 */
export function acceptOpening(offer: OpeningOffer, user: Keypair, policy: Policy, sequence: string | undefined): OpeningReply {
  if (arguments.length < 4) throw new Error("Pass what currentSequence returned, also when it is undefined"); // plain JavaScript
  const opening = read(offer, policy);
  const openedAt = BigInt(offer.openedAt);
  if (!verifyOpening(opening, user.publicKey(), openedAt, policy, sequence)) throw new Error("The opening is not what was agreed");
  return { signature: opening.getKeypairSignature(user), record: signClosings(user, openedAt, policy) };
}

/**
 * App side, step 3: checks the closings, stores them, then pays for the account.
 *
 * `offer` is the copy the server kept, never one that came back from the user.
 * `save` runs only for closings the owner of the address signed, so nobody can
 * overwrite another user's record. If this throws after `save`, ask `openingLanded` what happened.
 */
export async function openAccount(
  server: Horizon.Server, offer: OpeningOffer, reply: OpeningReply, policy: Policy,
  { sponsor, save }: { sponsor: Keypair; save: (record: ClosingRecord) => unknown },
): Promise<Submission> {
  if (reply.record.openedAt !== offer.openedAt) throw new Error("The closings are for another opening");
  const opening = read(offer, policy), { account } = reply.record;
  const joins = opening.source === account;
  const before = joins ? (BigInt(opening.sequence) - 1n).toString() : undefined;
  if (!verifyOpening(opening, account, BigInt(offer.openedAt), policy, before)) throw new Error("The closings are for another account");
  const problem = problemWith(reply.record, policy);
  if (problem) throw new Error(problem);
  opening.addSignature(account, reply.signature); // throws if it is not the user's
  if (joins) {
    const paid = TransactionBuilder.buildFeeBumpTransaction(sponsor, MAX_FEE, opening, policy.networkPassphrase);
    paid.sign(sponsor);
    await save(reply.record);
    const answer = await submit(server, paid);
    if (answer.accepted || !answer.codes.inner_transaction) return answer;
    const codes = { transaction: answer.codes.inner_transaction, operations: answer.codes.operations }; // as for a plain opening
    return { ...answer, codes, reason: explain(codes) };
  }
  opening.sign(sponsor);
  if (await findAccount(server, account)) throw new Error("This address already has an account");
  await save(reply.record);
  return submit(server, opening);
}

/** The account this record can close. Undefined: not opened yet, closed, or the address was opened in some other way. */
export async function openedAccount(server: Horizon.Server, record: ClosingRecord): Promise<Horizon.AccountResponse | undefined> {
  const account = await findAccount(server, record.account);
  if (!account) return undefined;
  const used = BigInt(account.sequence) - BigInt(record.openedAt); // an account opened in a later ledger starts 2^32 higher
  return used >= 0n && used < 1n << 32n ? account : undefined;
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
