/** Users the app already has: their accounts were opened without closings and join the next time they open the app. */
import { Asset, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import {
  acceptOpening, accountStatus, type ClosingRecord, currentSequence, DemoApp, offerOpening, openAccount, openingLanded, submit, sweepOne,
} from "../../src/core/index.ts";
import { closed, idle } from "./setup.ts";

/** What a wallet app does today: it pays for the account, and nobody signs a closing. */
async function openedLongAgo(app: DemoApp, count: number, tokens = [app.dollar]): Promise<Keypair[]> {
  const users = Array.from({ length: count }, () => Keypair.random());
  const builder = new TransactionBuilder(await app.server.loadAccount(app.policy.sponsor), {
    fee: "10000", networkPassphrase: app.policy.networkPassphrase,
  }).setTimeout(60);
  for (const source of users.map((user) => user.publicKey())) {
    builder.addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: source }))
      .addOperation(Operation.createAccount({ destination: source, startingBalance: "0" }));
    for (const asset of tokens) builder.addOperation(Operation.changeTrust({ asset, source }));
    builder
      .addOperation(Operation.endSponsoringFutureReserves({ source }));
  }
  const tx = builder.build();
  tx.sign(app.sponsor, ...users);
  expect(await submit(app.server, tx)).toMatchObject({ accepted: true });
  return users;
}

it("an account whose trustlines are not those of the policy cannot join, because no closing would fit it", async () => {
  const app = new DemoApp();
  await app.start();
  const other = new Asset("EUR", app.dollar.getIssuer());
  for (const tokens of [[], [other], [app.dollar, other]]) {
    const [user] = await openedLongAgo(app, 1, tokens);
    await expect(offerOpening(app.server, user!.publicKey(), app.policy)).rejects.toThrow("cannot join");
  }
}, 120_000);

it("accounts that were opened without closings can join, several at a time", async () => {
  const app = new DemoApp(), { server, policy } = app;
  await app.start();
  const users = await openedLongAgo(app, 3), keys = { sponsor: app.sponsor, guardIssuer: app.guardIssuer };
  await app.sendDollars(users[1]!.publicKey(), "5");

  const records = await Promise.all(users.map(async (user): Promise<ClosingRecord> => {
    const offer = await offerOpening(server, user.publicKey(), policy);
    const reply = acceptOpening(offer, user, policy, await currentSequence(server, user.publicKey()));
    let saved = false;
    expect(await openAccount(server, offer, reply, policy, { sponsor: app.sponsor, save: () => { saved = true; } })).toMatchObject({ accepted: true });
    expect(saved).toBe(true);
    expect(await openingLanded(server, reply.record)).toBe(true);
    return reply.record;
  }));

  // Before joining, the network treated the first account as idle for ever. Now its 90 days have started.
  expect(accountStatus(await server.loadAccount(users[0]!.publicKey()), policy)).toMatchObject({ state: "waiting" });
  const early = await sweepOne(server, records[2]!, policy, keys, { force: true });
  expect(early).toMatchObject({ action: "submitted", result: { accepted: false, reason: expect.stringContaining("not been idle long enough") } });

  await idle();
  expect(await sweepOne(server, records[0]!, policy, keys)).toMatchObject(closed);
  expect(await sweepOne(server, records[1]!, policy, keys, { force: true })).toMatchObject({
    action: "submitted", result: { accepted: false, reason: expect.stringContaining("holds 5 TESTUSD") },
  });
  expect(await app.lockedXlm()).toBe(3);
}, 180_000);
