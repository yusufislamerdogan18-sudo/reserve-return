/** What happens when someone changes the deal, and when a reply gets lost. */
import { Operation, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { beforeAll, expect, it } from "vitest";
import { buildClosing, buildOptOut, DemoApp, type DemoUser, prepareSubmission, submit } from "../../src/core/index.ts";
import { idle, refusal } from "./setup.ts";

const app = new DemoApp();
let tampered: DemoUser, optedOut: DemoUser, droppedLine: DemoUser;

beforeAll(async () => {
  await app.start();
  tampered = await app.openUser();
  optedOut = await app.openUser();
  droppedLine = await app.openUser();
  await app.userSends(optedOut.keys, (account) => buildOptOut(account, optedOut.record, app.policy));
  await app.userSends(droppedLine.keys, [Operation.changeTrust({ asset: app.dollar, limit: "0" })]);
  await idle();
}, 180_000);

it("refuses a closing whose destination was changed after signing", async () => {
  const { keys, record } = tampered;
  const forged = TransactionBuilder.cloneFrom(buildClosing(keys.publicKey(), BigInt(record.openedAt), 1, app.policy), { fee: "0" })
    .clearOperations().addOperation(Operation.accountMerge({ destination: app.dollarIssuer.publicKey() })).build() as Transaction;
  const signed = TransactionBuilder.fromXDR(record.closings[0]!, app.policy.networkPassphrase) as Transaction;
  forged.signatures.push(...signed.signatures);
  const answer = await submit(app.server, prepareSubmission(forged, app.sponsor, app.guardIssuer, app.policy.networkPassphrase));
  expect(answer).toMatchObject({ accepted: false, reason: expect.stringContaining("changed after") });
}, 60_000);

it("has no usable closing left after the user opts out", async () => {
  expect(await app.close(optedOut, true)).toMatchObject({ action: "out-of-closings" });
}, 60_000);

it("refuses when the user removed the app's trustline themselves", async () => {
  expect(await refusal(app, droppedLine)).toContain("trustline is gone");
}, 60_000);

it("does not open a second account when the reply to the first opening was lost", async () => {
  const before = await app.lockedXlm();
  const send = app.server.submitTransaction.bind(app.server);
  app.server.submitTransaction = (async (tx: Transaction) => {
    await send(tx);
    throw new Error("timeout: the reply got lost");
  }) as typeof app.server.submitTransaction;
  await expect(app.openUser()).rejects.toThrow("reply got lost");
  app.server.submitTransaction = send;
  const user = await app.openUser();
  expect((await app.server.loadAccount(user.keys.publicKey())).sequenceNumber()).toBe(user.record.openedAt);
  expect((await app.lockedXlm()) - before).toBe(1.5);
}, 60_000);
