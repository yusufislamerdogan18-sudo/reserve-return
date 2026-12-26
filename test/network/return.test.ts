/** Closing an account does not take the address, or what waits for it, away from its user. */
import { Asset, Claimant, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import { DemoApp, submit } from "../../src/core/index.ts";
import { closed, idle } from "./setup.ts";

it("a contract payment opens the closed address again, for the same key", async () => {
  const app = new DemoApp();
  await app.start();
  const { server, sponsor, policy } = app;
  const user = await app.openUser(), address = user.keys.publicKey();
  const waiting = new TransactionBuilder(await server.loadAccount(policy.sponsor), { fee: "1000", networkPassphrase: policy.networkPassphrase })
    .addOperation(Operation.createClaimableBalance({ asset: Asset.native(), amount: "3", claimants: [new Claimant(address)] }))
    .setTimeout(60).build();
  waiting.sign(sponsor);
  expect(await submit(server, waiting)).toMatchObject({ accepted: true });
  const other = await app.openUser();
  await idle();
  expect(await app.close(user, true)).toMatchObject(closed);
  await expect(server.loadAccount(address)).rejects.toThrow();

  // The app can open a closed address again, with new closings.
  expect(await app.close(other, true)).toMatchObject(closed);
  const reopened = await app.openUser(other.keys);
  expect((await server.loadAccount(other.keys.publicKey())).sequenceNumber()).toBe(reopened.record.openedAt);

  await app.contractPays(address, 2);
  const again = await server.loadAccount(address);
  expect(again.balances).toMatchObject([{ asset_type: "native", balance: "2.0000000" }]);
  expect(await app.close(user, true)).toMatchObject({ action: "out-of-closings" }); // the old signatures are dead

  const [balance] = (await server.claimableBalances().claimant(address).call()).records;
  await app.userSends(user.keys, [Operation.claimClaimableBalance({ balanceId: balance!.id })]);
  expect((await server.loadAccount(address)).balances).toMatchObject([{ balance: "5.0000000" }]);
}, 150_000);
