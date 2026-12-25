/** A second signer is not money: Stellar does not count it as an entry that blocks a merge. */
import { Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import { DemoApp } from "../../src/core/index.ts";
import { closed, idle } from "./setup.ts";

it("the app leaves an account with an extra signer alone, although the network would close it", async () => {
  const app = new DemoApp();
  await app.start();
  const user = await app.openUser();
  await app.userSends(user.keys, (account) => {
    const tx = new TransactionBuilder(account, { fee: "0", networkPassphrase: app.policy.networkPassphrase })
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: user.keys.publicKey(), source: app.sponsor.publicKey() }))
      .addOperation(Operation.setOptions({ signer: { ed25519PublicKey: Keypair.random().publicKey(), weight: 1 } }))
      .addOperation(Operation.endSponsoringFutureReserves({}))
      .setTimeout(60).build();
    tx.sign(app.sponsor);
    return tx;
  });
  await idle();
  expect(await app.close(user)).toMatchObject({ action: "skipped", status: { state: "in-use" } });
  expect(await app.close(user, true)).toMatchObject(closed);
}, 120_000);
