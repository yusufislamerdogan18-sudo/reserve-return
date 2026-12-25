/** Someone who is neither the user nor the app must not be able to stop a closing for free. */
import { Account, Asset, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import { checkGuardIssuer, DemoApp, fund, GUARD_ISSUER_FLAGS, guardAsset, submit } from "../../src/core/index.ts";
import { closed, idle } from "./setup.ts";

it.concurrent("an outsider's offer for the guard token does not block a closing", async () => {
  const app = new DemoApp();
  const outsider = Keypair.random();
  await Promise.all([app.start(), fund(outsider.publicKey())]);
  const user = await app.openUser();

  const guard = guardAsset(app.policy);
  const { sequence } = await app.server.loadAccount(outsider.publicKey());
  const attack = new TransactionBuilder(new Account(outsider.publicKey(), sequence), {
    fee: "10000", networkPassphrase: app.policy.networkPassphrase,
  })
    .addOperation(Operation.changeTrust({ asset: guard }))
    .addOperation(Operation.manageSellOffer({
      selling: Asset.native(), buying: guard, amount: "1", price: { n: 1, d: 1 },
    }))
    .setTimeout(60).build();
  attack.sign(outsider);
  const placed = await submit(app.server, attack);
  expect(placed).toMatchObject({ accepted: false, codes: { operations: ["op_success", "buy_not_authorized"] } });

  await idle();
  expect(await app.close(user, true)).toMatchObject(closed);
}, 180_000);

it.concurrent("a guard token somebody could hold before the flags were set is not used", async () => {
  const app = new DemoApp();
  const outsider = Keypair.random();
  await Promise.all([fund(app.guardIssuer.publicKey()), fund(outsider.publicKey())]);
  await expect(checkGuardIssuer(app.server, app.policy)).rejects.toThrow("missing");
  const send = async (from: Keypair, operation: ReturnType<typeof Operation.changeTrust>) => {
    const { sequence } = await app.server.loadAccount(from.publicKey());
    const tx = new TransactionBuilder(new Account(from.publicKey(), sequence), { fee: "10000", networkPassphrase: app.policy.networkPassphrase })
      .addOperation(operation).setTimeout(60).build();
    tx.sign(from);
    expect(await submit(app.server, tx)).toMatchObject({ accepted: true });
  };
  await send(outsider, Operation.changeTrust({ asset: guardAsset(app.policy) }));
  await send(app.guardIssuer, Operation.setOptions({ setFlags: GUARD_ISSUER_FLAGS }));
  await expect(checkGuardIssuer(app.server, app.policy)).rejects.toThrow("already hold");
}, 90_000);
