/** Which accounts the network lets the app close. */
import { beforeAll, expect, it } from "vitest";
import { DemoApp, type DemoUser } from "../../src/core/index.ts";
import { closed, idle, refusal } from "./setup.ts";

const app = new DemoApp();
let empty: DemoUser, atLimit: DemoUser, aboveLimit: DemoUser, funded: DemoUser;

beforeAll(async () => {
  await app.start();
  empty = await app.openUser();
  atLimit = await app.openUser();
  aboveLimit = await app.openUser();
  funded = await app.openUser();
  await app.sendXlm(atLimit.keys.publicKey(), "0.01");
  await app.sendXlm(aboveLimit.keys.publicKey(), "0.0100001");
  await app.sendXlm(funded.keys.publicKey(), "1");
  await idle();
}, 180_000);

it("closes the untouched account and frees 1.5 XLM", async () => {
  const before = await app.lockedXlm();
  expect(await app.close(empty)).toMatchObject(closed);
  expect(before - (await app.lockedXlm())).toBe(1.5);
}, 60_000);

it("draws the dust line exactly: 0.01 XLM closes, one stroop more does not", async () => {
  expect(await refusal(app, aboveLimit)).toContain("holds 0.0100001 XLM, more than the dust limit");
  expect(await app.close(atLimit, true)).toMatchObject(closed);
}, 60_000);

it("skips an account in use without spending a signature", async () => {
  expect(await app.close(funded)).toMatchObject({ action: "skipped", status: { state: "in-use" } });
}, 60_000);
