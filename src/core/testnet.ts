import {
  Account, Address, Asset, Contract, Horizon, Keypair, nativeToScVal, Operation, rpc, type Transaction, TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { acceptOpening, currentSequence, offerOpening, openAccount, openingLanded } from "./accounts.ts";
import { guardAsset, MAX_FEE, SEQUENCE_GAP } from "./closing.ts";
import { checkGuardIssuer, guardIssuerOperations } from "./guard-issuer.ts";
import { fund, hashHex, submit, type Submission, TESTNET } from "./network.ts";
import { sweepOne, type SweepResult } from "./sweep.ts";
import { type ClosingRecord, DEFAULT_DUST, type Policy } from "./types.ts";

export interface DemoUser { keys: Keypair; record: ClosingRecord; openedTx: string }

/** Stands in for 90 days. Long enough that two ledgers fit inside it. */
export const DEMO_IDLE_SECONDS = 20;

/** A throwaway wallet app on testnet: sponsor, guard issuer and a test dollar. */
export class DemoApp {
  readonly server = new Horizon.Server(TESTNET.horizon);
  readonly sponsor = Keypair.random();
  readonly guardIssuer = Keypair.random();
  readonly dollarIssuer = Keypair.random();
  readonly dollar = new Asset("TESTUSD", this.dollarIssuer.publicKey());
  readonly policy: Policy;
  /** An opening that was sent but not confirmed yet. */
  private unconfirmed?: DemoUser;

  constructor(idleSeconds = DEMO_IDLE_SECONDS) {
    this.policy = {
      networkPassphrase: TESTNET.passphrase, sponsor: this.sponsor.publicKey(),
      guardIssuer: this.guardIssuer.publicKey(), tokens: [{ asset: this.dollar, dust: DEFAULT_DUST }], idleSeconds, dustStroops: DEFAULT_DUST,
    };
  }

  async start(): Promise<void> {
    await Promise.all([this.sponsor, this.dollarIssuer].map((k) => fund(k.publicKey())));
    await this.mustSend(this.sponsor, [
      ...guardIssuerOperations(this.policy),
      Operation.changeTrust({ asset: this.dollar }), // the app needs a little of the token to close accounts with crumbs
      Operation.payment({ source: this.dollarIssuer.publicKey(), destination: this.sponsor.publicKey(), asset: this.dollar, amount: "1" }),
    ], this.guardIssuer, this.dollarIssuer);
    await checkGuardIssuer(this.server, this.policy);
  }

  /**
   * Plays both sides of an opening (see accounts.ts).
   * If the reply to the last opening got lost, its fate is settled first: never two openings at once.
   */
  async openUser(keys = Keypair.random()): Promise<DemoUser> {
    if (this.unconfirmed) {
      const earlier = this.unconfirmed;
      const landed = await openingLanded(this.server, earlier.record);
      this.unconfirmed = undefined;
      if (landed) return earlier;
    }
    for (let attempt = 1; ; attempt++) {
      const offer = await offerOpening(this.server, keys.publicKey(), this.policy);
      const reply = acceptOpening(offer, keys, this.policy, await currentSequence(this.server, keys.publicKey()));
      const openedTx = hashHex(TransactionBuilder.fromXDR(offer.opening, this.policy.networkPassphrase));
      const user = { keys, record: reply.record, openedTx };
      const answer = await openAccount(this.server, offer, reply, this.policy, {
        sponsor: this.sponsor, save: () => { this.unconfirmed = user; },
      });
      this.unconfirmed = undefined; // an answer is final: opened, or nothing was opened and nothing was paid
      if (!answer.accepted && answer.codes.transaction === "tx_too_late" && attempt < 3) continue;
      this.accepted(answer);
      return user;
    }
  }

  sendDollars = (to: string, amount: string) =>
    this.mustSend(this.dollarIssuer, [Operation.payment({ destination: to, asset: this.dollar, amount })]);
  sendXlm = (to: string, amount: string) =>
    this.mustSend(this.sponsor, [Operation.payment({ destination: to, asset: Asset.native(), amount })]);

  /** The user sends something themselves; the sponsor pays the fee. */
  async userSends(user: Keypair, build: xdr.Operation[] | ((account: Account) => Transaction)): Promise<string> {
    const account = await this.load(user.publicKey());
    const inner = typeof build === "function" ? build(account) : this.transaction(account, build, "0");
    inner.sign(user);
    const outer = TransactionBuilder.buildFeeBumpTransaction(this.sponsor, "1000", inner, this.policy.networkPassphrase);
    outer.sign(this.sponsor);
    return this.accepted(await submit(this.server, outer));
  }

  /**
   * A contract pays XLM to an address without an account: the network opens the account by itself
   * (Protocol 26, CAP-73). Nobody sponsors it this time, the first XLM is its reserve.
   */
  async contractPays(to: string, xlm: number): Promise<string> {
    const server = new rpc.Server(TESTNET.rpc);
    const from = this.dollarIssuer.publicKey();
    const transfer = new Contract(Asset.native().contractId(this.policy.networkPassphrase)).call("transfer",
      new Address(from).toScVal(), new Address(to).toScVal(), nativeToScVal(BigInt(xlm * 1e7), { type: "i128" }));
    const tx = await server.prepareTransaction(this.transaction(await this.load(from), [transfer], "1000000"));
    tx.sign(this.dollarIssuer);
    const { hash } = await server.sendTransaction(tx);
    const { status } = await server.pollTransaction(hash, { attempts: 30 });
    if (status !== "SUCCESS") throw new Error(`The contract payment ended with ${status}`);
    return hash;
  }

  /** Somebody else tries to stand in the way of every closing with an offer for the guard token. Returns the refusal. */
  async strangerBlocks(): Promise<Extract<Submission, { accepted: false }>> {
    const stranger = Keypair.random(), guard = guardAsset(this.policy);
    await fund(stranger.publicKey());
    const tx = this.transaction(await this.load(stranger.publicKey()), [
      Operation.changeTrust({ asset: guard }),
      Operation.manageSellOffer({ selling: Asset.native(), buying: guard, amount: "1", price: { n: 1, d: 1 } }),
    ], "10000");
    tx.sign(stranger);
    const answer = await submit(this.server, tx);
    if (answer.accepted) throw new Error("The network let a stranger trade the guard token");
    return answer;
  }

  close(user: DemoUser, force = false): Promise<SweepResult> {
    return sweepOne(this.server, user.record, this.policy, { sponsor: this.sponsor, guardIssuer: this.guardIssuer }, { force });
  }

  /** For comparison only: the user signs a closing without our XLM check. Same idle rule, same clean-up. */
  signUnchecked({ keys, record }: DemoUser): Transaction {
    const first = BigInt(record.openedAt) + SEQUENCE_GAP;
    const plain = new TransactionBuilder(new Account(record.account, (first - 1n).toString()), {
      fee: "0", networkPassphrase: this.policy.networkPassphrase, timebounds: { minTime: 0, maxTime: 0 },
    }).setMinAccountSequence(record.openedAt).setMinAccountSequenceAge(BigInt(this.policy.idleSeconds))
      .addOperation(Operation.changeTrust({ asset: this.dollar, limit: "0" }))
      .addOperation(Operation.accountMerge({ destination: this.sponsor.publicKey() }))
      .build();
    plain.sign(keys);
    return plain;
  }

  async closeUnchecked(plain: Transaction): Promise<Submission> {
    const outer = TransactionBuilder.buildFeeBumpTransaction(this.sponsor, MAX_FEE, plain, this.policy.networkPassphrase);
    outer.sign(this.sponsor);
    return submit(this.server, outer);
  }

  /** XLM the sponsor cannot spend because it backs other accounts' reserves. */
  async lockedXlm(): Promise<number> {
    const account = await this.server.loadAccount(this.sponsor.publicKey());
    return account.num_sponsoring * 0.5;
  }

  private async load(address: string): Promise<Account> {
    return new Account(address, (await this.server.loadAccount(address)).sequenceNumber());
  }

  private async mustSend(source: Keypair, operations: xdr.Operation[], ...alsoSign: Keypair[]): Promise<string> {
    const tx = this.transaction(await this.load(source.publicKey()), operations, "10000");
    tx.sign(source, ...alsoSign);
    return this.accepted(await submit(this.server, tx));
  }

  private transaction(account: Account, operations: xdr.Operation[], fee: string): Transaction {
    const builder = new TransactionBuilder(account, { fee, networkPassphrase: this.policy.networkPassphrase }).setTimeout(120);
    operations.forEach((op) => builder.addOperation(op));
    return builder.build();
  }

  private accepted(result: Submission): string {
    if (!result.accepted) throw new Error(result.reason);
    return result.hash;
  }
}
