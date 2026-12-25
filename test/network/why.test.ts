/** Why this exists: Stellar's own way to stop sponsoring does not work on an empty account. */
import { Account, Operation, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import { DemoApp, submit } from "../../src/core/index.ts";
import { closed, idle } from "./setup.ts";

it("revoking the sponsorship is refused where a signed closing works", async () => {
  const app = new DemoApp();
  await app.start();
  const user = await app.openUser();
  const account = user.keys.publicKey();
  const asSponsor = async (operation: xdr.Operation) => {
    const { sequence } = await app.server.loadAccount(app.sponsor.publicKey());
    const tx = new TransactionBuilder(new Account(app.sponsor.publicKey(), sequence), {
      fee: "10000", networkPassphrase: app.policy.networkPassphrase,
    }).addOperation(operation).setTimeout(60).build();
    tx.sign(app.sponsor);
    return submit(app.server, tx);
  };

  const lowReserve = { accepted: false, codes: { operations: ["op_low_reserve"] } };
  expect(await asSponsor(Operation.revokeAccountSponsorship({ account }))).toMatchObject(lowReserve);
  expect(await asSponsor(Operation.revokeTrustlineSponsorship({ account, asset: app.dollar }))).toMatchObject(lowReserve);
  expect(await app.lockedXlm()).toBe(1.5);

  await idle();
  expect(await app.close(user)).toMatchObject(closed);
  expect(await app.lockedXlm()).toBe(0);
}, 180_000);
