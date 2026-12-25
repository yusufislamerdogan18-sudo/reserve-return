/** A lost connection must never make the app pay for two accounts. */
import type { FeeBumpTransaction, Transaction } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import { DemoApp } from "../../src/core/index.ts";

type Send = (tx: Transaction | FeeBumpTransaction) => Promise<unknown>;
const pause = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

const cases: [string, (send: Send, tx: Transaction | FeeBumpTransaction) => Promise<unknown>][] = [
  ["after the opening landed", (send, tx) => send(tx)],
  ["while the opening was on its way", async (send, tx) => void send(tx).catch(() => undefined)],
  ["and the opening arrived seconds later", async (send, tx) => void pause(4).then(() => send(tx)).catch(() => undefined)],
  ["before the opening was sent", async () => undefined],
];

it.concurrent.each(cases)("opens one account when the connection dropped %s", async (_, deliver) => {
  const app = new DemoApp();
  await app.start();
  const send = app.server.submitTransaction.bind(app.server) as Send;
  let openings = 0;
  app.server.submitTransaction = (async (tx: Transaction) => {
    openings++;
    await deliver(send, tx);
    throw new Error("the connection dropped");
  }) as typeof app.server.submitTransaction;
  await expect(app.openUser()).rejects.toThrow("connection dropped");
  app.server.submitTransaction = send as typeof app.server.submitTransaction;

  const user = await app.openUser(); // the user tries again at once
  expect(openings).toBe(1);
  expect((await app.server.loadAccount(user.keys.publicKey())).sequenceNumber()).toBe(user.record.openedAt);
  await pause(6); // time for a late opening to show up
  expect(await app.lockedXlm()).toBe(1.5);
}, 120_000);
