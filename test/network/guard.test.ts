/** What the XLM check is for: the same account, closed with and without it. */
import { expect, it } from "vitest";
import { DemoApp } from "../../src/core/index.ts";
import { idle, refusal } from "./setup.ts";

it("a closing signed in advance takes the user's XLM, unless it carries the check", async () => {
  const app = new DemoApp();
  await app.start();
  const checked = await app.openUser(), unchecked = await app.openUser();
  const signedInAdvance = app.signUnchecked(unchecked);
  for (const { keys } of [checked, unchecked]) await app.sendXlm(keys.publicKey(), "1");
  await idle();

  expect(await refusal(app, checked)).toContain("holds 1 XLM");

  const plain = await app.closeUnchecked(signedInAdvance);
  expect(plain).toMatchObject({ accepted: true });
  const { records } = await app.server.effects().forTransaction(plain.hash).call();
  expect(records).toContainEqual(expect.objectContaining({
    type: "account_credited", account: app.sponsor.publicKey(), amount: "1.0000000",
  }));
}, 180_000);
