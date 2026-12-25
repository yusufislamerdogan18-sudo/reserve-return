/** The app's own preview must never send a closing too early: a refused one is used up. */
import { expect, it } from "vitest";
import { DemoApp } from "../../src/core/index.ts";
import { closed } from "./setup.ts";

it("asks again and again, and the first closing it sends is accepted", async () => {
  const app = new DemoApp();
  await app.start();
  const user = await app.openUser();
  let answer = await app.close(user);
  while (answer.action === "skipped") {
    await new Promise((done) => setTimeout(done, 1500));
    answer = await app.close(user);
  }
  expect(answer).toMatchObject(closed);
}, 120_000);
