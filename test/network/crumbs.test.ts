/** Token crumbs: left after use, or sent by a stranger to keep the XLM locked. */
import { beforeAll, expect, it } from "vitest";
import { DemoApp, type DemoUser, nextClosing, prepareSubmission, submit } from "../../src/core/index.ts";
import { closed, idle, refusal } from "./setup.ts";

const app = new DemoApp();
let speck: DemoUser, atLimit: DemoUser, aboveLimit: DemoUser, untouched: DemoUser;
const dollars = async (address: string) =>
  (await app.server.loadAccount(address)).balances.find((b) => "asset_code" in b && b.asset_code === "TESTUSD")?.balance;

beforeAll(async () => {
  await app.start();
  speck = await app.openUser();
  atLimit = await app.openUser();
  aboveLimit = await app.openUser();
  untouched = await app.openUser();
  await app.sendDollars(speck.keys.publicKey(), "0.0000001");
  await app.sendDollars(atLimit.keys.publicKey(), "0.01");
  await app.sendDollars(aboveLimit.keys.publicKey(), "0.0100001");
  await idle();
}, 180_000);

it("closes accounts with up to 0.01 of the token and gets its own top-up back", async () => {
  expect(await dollars(app.sponsor.publicKey())).toBe("1.0000000");
  expect(await app.close(speck)).toMatchObject(closed);
  expect(await app.close(atLimit)).toMatchObject(closed);
  expect(await dollars(app.sponsor.publicKey())).toBe("1.0100001"); // the crumbs, nothing more
}, 60_000);

it("one unit above the limit is the user's money: refused", async () => {
  expect(await refusal(app, aboveLimit)).toContain("holds 0.0100001 TESTUSD");
  expect(await dollars(aboveLimit.keys.publicKey())).toBe("0.0100001");
}, 60_000);

it("the network refuses the crumb closing unless the balance is exactly the limit", async () => {
  const closing = nextClosing(untouched.record, BigInt(untouched.record.openedAt), app.policy, true)!;
  const answer = await submit(app.server, prepareSubmission(closing, app.sponsor, app.guardIssuer, app.policy.networkPassphrase));
  expect(answer).toMatchObject({ accepted: false, reason: expect.stringContaining("token balance changed") });
}, 60_000);
