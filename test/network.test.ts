/** Runs against live testnet with throwaway accounts: `npm run test:network` (about two minutes). */
import { Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { buildClosing, buildOptOut, DemoApp, type DemoUser, prepareSubmission, submit } from "../src/core/index.ts";

const IDLE = 40;
const app = new DemoApp(IDLE);
const users: Record<string, DemoUser> = {};
const refusal = async (user: DemoUser) => {
  const out = await app.close(user, true);
  if (out.action !== "submitted" || out.result.accepted) throw new Error(`Expected a refusal, got ${JSON.stringify(out)}`);
  return out.result.reason;
};

beforeAll(async () => {
  await app.start();
  for (const name of ["fresh", "refilled", "otherAsset", "optedOut", "droppedLine", "tampered", "atLimit", "aboveLimit"]) users[name] = await app.openUser();
  await app.sendDollars(users.refilled!.keys.publicKey(), "5");
  await app.sendXlm(users.atLimit!.keys.publicKey(), "0.01");
  await app.sendXlm(users.aboveLimit!.keys.publicKey(), "0.0100001");
  await app.userSends(users.optedOut!.keys, (account) => buildOptOut(account, users.optedOut!.record, app.policy));
  await app.userSends(users.droppedLine!.keys, [Operation.changeTrust({ asset: app.dollar, limit: "0" })]);
}, 180_000);

describe("what the network itself enforces", () => {
  it("refuses an account that was just opened", async () => {
    const late = await app.openUser();
    expect(await refusal(late)).toContain("too recently");
  }, 60_000);

  it("refuses a balance, then closes with the second signature once it is empty and idle again", async () => {
    await new Promise((r) => setTimeout(r, (IDLE + 5) * 1000));
    const user = users.refilled!;
    expect(await refusal(user)).toContain("token balance");
    await app.userSends(user.keys, [Operation.payment({ destination: app.dollarIssuer.publicKey(), asset: app.dollar, amount: "5" })]);
    expect(await refusal(user)).toContain("too recently");
    await new Promise((r) => setTimeout(r, (IDLE + 5) * 1000));
    expect(await app.close(user)).toMatchObject({ action: "submitted", result: { accepted: true } });
    expect(await app.close(user)).toMatchObject({ action: "gone" });
  }, 180_000);

  it("refuses a closing whose destination was changed after signing", async () => {
    const { keys, record } = users.tampered!;
    const forged = buildClosing(keys.publicKey(), BigInt(record.openedAt), 1, { ...app.policy });
    const other = TransactionBuilder.cloneFrom(forged, { fee: "0" })
      .clearOperations().addOperation(Operation.accountMerge({ destination: app.dollarIssuer.publicKey() })).build() as Transaction;
    const signed = TransactionBuilder.fromXDR(record.closings[0]!, app.policy.networkPassphrase) as Transaction;
    other.signatures.push(...signed.signatures);
    const answer = await submit(app.server, prepareSubmission(other, app.sponsor, app.guardIssuer, app.policy.networkPassphrase));
    expect(answer).toMatchObject({ accepted: false, reason: expect.stringContaining("changed after") });
  }, 60_000);

  it("has no usable closing left after the user opts out", async () => {
    expect(await app.close(users.optedOut!, true)).toMatchObject({ action: "out-of-closings" });
  }, 60_000);

  it("refuses when the user removed the app's trustline themselves", async () => {
    expect(await refusal(users.droppedLine!)).toContain("trustline is gone");
  }, 60_000);

  it("draws the dust line exactly: 0.01 XLM closes, one stroop more does not", async () => {
    expect(await refusal(users.aboveLimit!)).toContain("dust limit");
    expect(await app.close(users.atLimit!, true)).toMatchObject({ action: "submitted", result: { accepted: true } });
  }, 60_000);

  it("skips an account in use without spending a signature", async () => {
    await app.sendXlm(users.otherAsset!.keys.publicKey(), "1");
    expect(await app.close(users.otherAsset!)).toMatchObject({ action: "skipped", status: { state: "in-use" } });
  }, 60_000);

  it("closes the untouched account and frees 1.5 XLM", async () => {
    const before = await app.lockedXlm();
    expect(await app.close(users.fresh!)).toMatchObject({ action: "submitted", result: { accepted: true } });
    expect(before - (await app.lockedXlm())).toBe(1.5);
  }, 60_000);
});
