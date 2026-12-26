/**
 * A small wallet app in two halves, the phone and the server. They only exchange JSON,
 * so you can put your own API between them. Run it on testnet with `npm run example`.
 */
import { Asset, Horizon, Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  acceptOpening, checkGuardIssuer, type ClosingRecord, currentSequence, DEFAULT_DUST, guardIssuerOperations, offerOpening, openAccount, openingLanded,
  type OpeningOffer, type OpeningReply, type Policy, recordId, sweep,
} from "reserve-return";

const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const sponsor = Keypair.random(); // pays the reserves
const guardIssuer = Keypair.random(); // issues the guard token, nothing else

/** Ship the same policy in the phone app and on the server. */
const policy: Policy = {
  networkPassphrase: Networks.TESTNET,
  sponsor: sponsor.publicKey(),
  guardIssuer: guardIssuer.publicKey(),
  tokens: [{ asset: new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"), dust: DEFAULT_DUST }],
  idleSeconds: 20, // use 90 * 86400 in your app
  dustStroops: DEFAULT_DUST,
};

/** The server. It holds the sponsor's key and one record per user, never a user's key. */
const appServer = {
  offers: new Map<string, OpeningOffer>(), // by session, so that nobody can replace another user's offer
  records: new Map<string, string>(), // your database

  /** Once, before the first user. */
  async setUp() {
    const setup = new TransactionBuilder(await horizon.loadAccount(policy.sponsor), {
      fee: "10000", networkPassphrase: policy.networkPassphrase,
    }).setTimeout(60);
    guardIssuerOperations(policy).forEach((operation) => setup.addOperation(operation));
    const tx = setup.build();
    tx.sign(sponsor, guardIssuer);
    await horizon.submitTransaction(tx);
    await checkGuardIssuer(horizon, policy);
  },

  async signUp(session: string, address: string): Promise<string> {
    const offer = await offerOpening(horizon, address, policy);
    this.offers.set(session, offer);
    return JSON.stringify(offer);
  },

  async finish(session: string, message: string): Promise<boolean> {
    const offer = this.offers.get(session);
    if (!offer) throw new Error("Sign up first");
    const reply = JSON.parse(message) as OpeningReply;
    let saved = false;
    const save = (record: ClosingRecord) => { this.records.set(recordId(record), JSON.stringify(record)); saved = true; };
    try {
      return (await openAccount(horizon, offer, reply, policy, { sponsor, save })).accepted;
    } catch (error) {
      if (!saved) throw error; // the phone's answer was wrong, nothing was sent
      return openingLanded(horizon, reply.record); // the network's reply got lost
    }
  },

  /** Every night. */
  async closeUnused() {
    const records = [...this.records.values()].map((record) => JSON.parse(record));
    for await (const result of sweep(horizon, records, policy, { sponsor, guardIssuer })) {
      // closed last time, never opened, or cancelled by the user
      if (result.action === "gone" || result.action === "out-of-closings") this.records.delete(recordId(result));
      console.log("  ", result.account.slice(0, 6), JSON.stringify(result.action === "skipped" ? result.status : result));
    }
  },
};

/** The phone. The user's key never leaves it. */
async function phoneSignsUp(): Promise<Keypair> {
  const user = Keypair.random(), session = crypto.randomUUID();
  const offer = JSON.parse(await appServer.signUp(session, user.publicKey())) as OpeningOffer;
  const sequence = await currentSequence(horizon, user.publicKey()); // the phone looks for itself
  const reply = acceptOpening(offer, user, policy, sequence); // throws if the server asks for anything else
  if (!await appServer.finish(session, JSON.stringify(reply))) throw new Error("The account was not opened");
  return user;
}

await fetch(`https://friendbot.stellar.org?addr=${sponsor.publicKey()}`);
await appServer.setUp();
await phoneSignsUp();
await phoneSignsUp();
console.log("Two accounts opened. The app looks at them right away:");
await appServer.closeUnused();
console.log("And again after the idle time:");
await new Promise((done) => setTimeout(done, 25_000));
await appServer.closeUnused();
console.log("The next night both are gone:");
await appServer.closeUnused();
if (appServer.records.size) {
  console.log("UNEXPECTED: an unused account is still open.");
  process.exitCode = 1;
}
