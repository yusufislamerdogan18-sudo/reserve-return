/** One account through its life: too early, in use, empty again, closed. */
import { Operation } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import { DemoApp } from "../../src/core/index.ts";
import { closed, idle, refusal } from "./setup.ts";

it("closes with the second signature once the account is empty and idle again", async () => {
  const app = new DemoApp();
  await app.start();
  const user = await app.openUser();
  expect(await refusal(app, user)).toContain("idle long enough");
  await app.sendDollars(user.keys.publicKey(), "5");
  await idle();
  expect(await refusal(app, user)).toContain("holds 5 TESTUSD");
  await app.userSends(user.keys, [Operation.payment({ destination: app.dollarIssuer.publicKey(), asset: app.dollar, amount: "5" })]);
  expect(await refusal(app, user)).toContain("idle long enough");
  await idle();
  expect(await app.close(user)).toMatchObject(closed);
  expect(await app.close(user)).toMatchObject({ action: "gone" });
}, 240_000);
