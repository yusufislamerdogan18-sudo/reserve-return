import { Account, type Horizon, type Keypair, NotFoundError, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { signClosings } from "./closing.ts";
import { latestLedger, submit, type Submission } from "./network.ts";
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

/** App side, step 1: prepares the opening for a new address. Nothing is paid yet. */
export async function offerOpening(server: Horizon.Server, user: string, policy: Policy): Promise<OpeningOffer> {
  const [sponsor, ledger] = await Promise.all([server.loadAccount(policy.sponsor), latestLedger(server)]);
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
 * App side, step 3: checks the closings, then pays for the account.
 *
 * It signs its own copy of the opening, never one that came back from the user.
 * Store `reply.record` first: if this throws, the outcome is unknown until `openingLanded` tells.
 */
export async function openAccount(
  server: Horizon.Server, offer: OpeningOffer, reply: OpeningReply, sponsor: Keypair, policy: Policy,
): Promise<Submission> {
  if (reply.record.openedAt !== offer.openedAt) throw new Error("The closings are for another opening");
  const opening = read(offer, policy);
  if (!verifyOpening(opening, reply.record.account, BigInt(offer.openedAt), policy)) throw new Error("The closings are for another account");
  const problem = problemWith(reply.record, policy);
  if (problem) throw new Error(problem);
  opening.addSignature(reply.record.account, reply.signature);
  opening.sign(sponsor);
  return submit(server, opening);
}

/** After a lost reply: waits until the opening shows up or can no longer land (its ledger limit). */
export async function openingLanded(server: Horizon.Server, record: ClosingRecord): Promise<boolean> {
  const lastLedger = Number(BigInt(record.openedAt) >> 32n);
  for (;;) {
    const ledger = await latestLedger(server); // read before the account, so a late opening is not missed
    try {
      await server.loadAccount(record.account);
      return true;
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
    if (ledger > lastLedger) return false;
    await new Promise((done) => setTimeout(done, 1000));
  }
}
