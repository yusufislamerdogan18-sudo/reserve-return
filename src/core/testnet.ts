import {
  Account, Asset, Horizon, Keypair, NotFoundError, Operation, type Transaction, TransactionBuilder, type xdr,
} from "@stellar/stellar-sdk";
import { signClosings } from "./closing.ts";
import { GUARD_ISSUER_FLAGS } from "./guard.ts";
import { checkGuardIssuer } from "./guard-issuer.ts";
import { fund, hashHex, latestLedger, submit, type Submission, TESTNET } from "./network.ts";
import { buildOpening, planOpenedAt } from "./opening.ts";
import { sweepOne, type SweepResult } from "./sweep.ts";
import { type ClosingRecord, DEFAULT_DUST, type Policy } from "./types.ts";
import { problemWith, verifyOpening } from "./verify.ts";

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
    await Promise.all([this.sponsor, this.guardIssuer, this.dollarIssuer].map((k) => fund(k.publicKey())));
    await this.mustSend(this.sponsor, [
      Operation.setOptions({ source: this.guardIssuer.publicKey(), setFlags: GUARD_ISSUER_FLAGS }),
      Operation.changeTrust({ asset: this.dollar }), // the app needs a little of the token to close accounts with crumbs
      Operation.payment({ source: this.dollarIssuer.publicKey(), destination: this.sponsor.publicKey(), asset: this.dollar, amount: "1" }),
    ], this.guardIssuer, this.dollarIssuer);
    await checkGuardIssuer(this.server, this.policy);
  }

  /**
   * Each side checks before it commits: the user checks the opening before signing it,
   * the app checks the signed closings before paying for the account.
   * If the reply to the last opening got lost, its fate is settled first: never two openings at once.
   */
  async openUser(): Promise<DemoUser> {
    const earlier = this.unconfirmed && await this.settle(this.unconfirmed);
    if (earlier) return earlier;
    for (let attempt = 1; ; attempt++) {
      const keys = Keypair.random();
      const openedAt = planOpenedAt(await latestLedger(this.server));
      const opening = buildOpening(await this.load(this.sponsor.publicKey()), keys.publicKey(), openedAt, this.policy);
      if (!verifyOpening(opening, keys.publicKey(), openedAt, this.policy)) throw new Error("The opening is not what was agreed");
      const record = signClosings(keys, openedAt, this.policy);
      const problem = problemWith(record, this.policy);
      if (problem) throw new Error(problem);
      opening.sign(this.sponsor, keys);
      const user = { keys, record, openedTx: hashHex(opening) };
      this.unconfirmed = user;
      const answer = await submit(this.server, opening);
      if (!answer.accepted) {
        this.unconfirmed = undefined; // a refusal is final: nothing was opened and nothing was paid
        if (answer.codes.transaction === "tx_too_late" && attempt < 3) continue;
      }
      this.accepted(answer);
      return this.confirm(user);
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

  close(user: DemoUser, force = false): Promise<SweepResult> {
    return sweepOne(this.server, user.record, this.policy, { sponsor: this.sponsor, guardIssuer: this.guardIssuer }, { force });
  }

  /** XLM the sponsor cannot spend because it backs other accounts' reserves. */
  async lockedXlm(): Promise<number> {
    const account = await this.server.loadAccount(this.sponsor.publicKey());
    return account.num_sponsoring * 0.5;
  }

  /** Waits until an opening without a reply either shows up or can no longer land (its ledger limit). */
  private async settle(user: DemoUser): Promise<DemoUser | undefined> {
    const lastLedger = Number(BigInt(user.record.openedAt) >> 32n);
    for (;;) {
      const ledger = await latestLedger(this.server);
      if (await this.exists(user.keys.publicKey())) return this.confirm(user);
      if (ledger > lastLedger) return void (this.unconfirmed = undefined);
      await new Promise((done) => setTimeout(done, 1000));
    }
  }

  private async confirm(user: DemoUser): Promise<DemoUser> {
    const { sequence } = await this.server.loadAccount(user.record.account);
    this.unconfirmed = undefined;
    if (sequence !== user.record.openedAt) throw new Error("The opening landed too late; its closings do not fit");
    return user;
  }

  private async exists(address: string): Promise<boolean> {
    try {
      await this.server.loadAccount(address);
      return true;
    } catch (error) {
      if (error instanceof NotFoundError) return false;
      throw error;
    }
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
