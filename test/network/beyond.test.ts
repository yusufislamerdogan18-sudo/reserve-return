/** Two things the network does not count by itself: contract tokens, and use inside the app's own transactions. */
import { Asset, Operation, rpc, TransactionBuilder } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import { DemoApp, holdsContractToken, submit, sweep, TESTNET, usedNow } from "../../src/core/index.ts";
import { closed, idle, refusal } from "./setup.ts";

it.concurrent("a sweep keeps an account whose contract token balance is not zero", async () => {
  const app = new DemoApp();
  await app.start();
  const empty = await app.openUser(), holder = await app.openUser();
  // The contract of XLM itself stands in for a contract token. 0.005 XLM is too little for the network to refuse.
  await app.sendXlm(holder.keys.publicKey(), "0.005");
  const token = Asset.native().contractId(app.policy.networkPassphrase);
  await idle();
  const results = [];
  for await (const result of sweep(app.server, [empty.record, holder.record], app.policy, app, {
    alsoCheck: holdsContractToken(new rpc.Server(TESTNET.rpc), [token], app.policy),
  })) results.push(result);
  expect(results).toMatchObject([closed, { action: "skipped", status: { state: "in-use", reason: expect.stringContaining(token) } }]);
}, 120_000);

it.concurrent("a payment inside the app's transaction restarts the idle time if it says usedNow", async () => {
  const app = new DemoApp();
  await app.start();
  const plain = await app.openUser(), marked = await app.openUser();
  await idle();
  const builder = new TransactionBuilder(await app.server.loadAccount(app.policy.sponsor), { fee: "1000", networkPassphrase: app.policy.networkPassphrase });
  for (const { keys } of [plain, marked]) {
    builder.addOperation(Operation.changeTrust({ asset: app.dollar, limit: "1000", source: keys.publicKey() })); // any use
  }
  const tx = builder.addOperation(usedNow(marked.keys.publicKey())).setTimeout(60).build();
  tx.sign(app.sponsor, plain.keys, marked.keys);
  expect(await submit(app.server, tx)).toMatchObject({ accepted: true });
  expect(await refusal(app, marked)).toBe("The account has not been idle long enough");
  expect(await app.close(plain, true)).toMatchObject(closed); // the network alone does not count it
}, 120_000);
