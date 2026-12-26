/** Trouble on the app's side must not use up the user's signatures. */
import { Account, Asset, type FeeBumpTransaction, Keypair, Operation, type Transaction, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import { DemoApp, submit } from "../../src/core/index.ts";
import { closed, idle } from "./setup.ts";

async function sponsorSends(app: DemoApp, ...operations: xdr.Operation[]) {
  const { sequence } = await app.server.loadAccount(app.sponsor.publicKey());
  const builder = new TransactionBuilder(new Account(app.sponsor.publicKey(), sequence), { fee: "1000", networkPassphrase: app.policy.networkPassphrase }).setTimeout(60);
  operations.forEach((operation) => builder.addOperation(operation));
  const tx = builder.build();
  tx.sign(app.sponsor);
  expect(await submit(app.server, tx)).toMatchObject({ accepted: true });
}

it.concurrent("waits, without using up a closing, until the app has XLM and tokens again", async () => {
  const app = new DemoApp();
  await app.start();
  const user = await app.openUser();
  const sequence = async () => (await app.server.loadAccount(user.keys.publicKey())).sequence;
  await app.sendDollars(user.keys.publicKey(), "0.0000001");
  // A memo rule on the app's account must not get in the way either.
  await sponsorSends(app, Operation.manageData({ name: "config.memo_required", value: "1" }),
    Operation.payment({ destination: app.dollarIssuer.publicKey(), asset: app.dollar, amount: "1" }));
  await idle();
  const before = await sequence();
  expect(await app.close(user)).toMatchObject({ action: "app-not-ready", reason: expect.stringContaining("needs a little TESTUSD") });
  await app.sendDollars(app.sponsor.publicKey(), "1");

  const { balances, subentry_count, num_sponsoring } = await app.server.loadAccount(app.sponsor.publicKey());
  const xlm = Number(balances.find((b) => b.asset_type === "native")!.balance);
  const rest = 0.5 * (2 + subentry_count + num_sponsoring) + 0.9;
  await sponsorSends(app, Operation.payment({ destination: app.dollarIssuer.publicKey(), asset: Asset.native(), amount: (xlm - rest).toFixed(7) }));
  expect(await app.close(user)).toMatchObject({ action: "app-not-ready", reason: expect.stringContaining("spare XLM") });
  expect(await sequence()).toBe(before);

  const payer = Keypair.random();
  await fetch(`https://friendbot.stellar.org?addr=${payer.publicKey()}`);
  const refill = new TransactionBuilder(new Account(payer.publicKey(), (await app.server.loadAccount(payer.publicKey())).sequence), {
    fee: "1000", networkPassphrase: app.policy.networkPassphrase,
  }).addOperation(Operation.payment({ destination: app.sponsor.publicKey(), asset: Asset.native(), amount: "0.2" })).setTimeout(60).build();
  refill.sign(payer);
  expect(await submit(app.server, refill)).toMatchObject({ accepted: true });
  expect(await app.close(user)).toMatchObject(closed);
}, 150_000);

it.concurrent("a crumb sent between the top-up and the closing keeps the account open, and the reason shows today's balance", async () => {
  const app = new DemoApp();
  await app.start();
  const user = await app.openUser();
  await app.sendDollars(user.keys.publicKey(), "0.0000001");
  await idle();
  const send = app.server.submitTransaction.bind(app.server);
  let sent = 0;
  app.server.submitTransaction = (async (tx: Transaction | FeeBumpTransaction, options?: object) => {
    const answer = await send(tx, options);
    if (++sent === 1) { // the top-up just landed: a stranger is faster than the closing
      app.server.submitTransaction = send;
      await app.sendDollars(user.keys.publicKey(), "0.0000001");
    }
    return answer;
  }) as typeof app.server.submitTransaction;
  expect(await app.close(user)).toMatchObject({ result: { accepted: false, reason: "The account holds 0.0100001 TESTUSD" } });
}, 120_000);
