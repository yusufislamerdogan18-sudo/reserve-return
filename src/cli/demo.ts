import { mkdir, writeFile } from "node:fs/promises";
import { Operation } from "@stellar/stellar-sdk";
import { DEMO_IDLE_SECONDS, DemoApp, TESTNET, type SweepResult } from "../core/index.ts";

const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));
const line = (text = "") => console.log(text);
const link = (hash: string) => `${TESTNET.explorer}/tx/${hash}`;

function describe(result: SweepResult): { closed: boolean; text: string; hash?: string } {
  if (result.action !== "submitted") return { closed: false, text: result.action === "app-not-ready" ? result.reason : result.action };
  const { result: answer } = result;
  return answer.accepted
    ? { closed: true, text: "CLOSED, reserve returned", hash: answer.hash }
    : { closed: false, text: `REFUSED by the network: ${answer.reason}`, hash: answer.hash };
}

line("Reserve Return, live on Stellar testnet. Takes about two minutes.\n");
const app = new DemoApp();
await app.start();
line(`Wallet app (sponsor): ${TESTNET.explorer}/account/${app.sponsor.publicKey()}`);

const names = ["never used", "got XLM and token spam", "holds 5 test dollars", "holds 1 XLM", "used a moment ago", "holds 1 XLM, plain closing"] as const;
const users = [];
for (const name of names) {
  users.push({ name, user: await app.openUser() });
  line(`  opened: ${name}`);
}
const [, spammed, dollars, xlm, active, unchecked] = users;
const plainClosing = app.signUnchecked(unchecked!.user); // before any XLM arrives, like the others
await app.sendDollars(dollars!.user.keys.publicKey(), "5");
await app.sendXlm(xlm!.user.keys.publicKey(), "1");
await app.sendXlm(unchecked!.user.keys.publicKey(), "1");
await app.sendXlm(spammed!.user.keys.publicKey(), "0.0000001");
await app.sendDollars(spammed!.user.keys.publicKey(), "0.0000001");

const before = await app.lockedXlm();
line(`\nXLM the app has locked for these users: ${before}`);
line(`Waiting ${DEMO_IDLE_SECONDS} seconds of idle time (90 days in real use)...`);
await wait(DEMO_IDLE_SECONDS + 5);

line("\nThe app now tries to close the first five, skipping its own safety check:");
const expected = ["CLOSED", "CLOSED", "holds 5 TESTUSD", "holds 1 XLM", "not been idle long enough"];
const evidence = [];
let failed = false;
for (const [i, { name, user }] of users.slice(0, 5).entries()) {
  if (user === active!.user) await app.userSends(user.keys, [Operation.bumpSequence({ bumpTo: "0" })]);
  const outcome = describe(await app.close(user, true));
  if (!outcome.text.includes(expected[i]!)) failed = true;
  evidence.push({ account: user.keys.publicKey(), case: name, opened: user.openedTx, ...outcome });
  line(`  ${name.padEnd(26)} ${outcome.text}`);
  if (outcome.hash && outcome.closed) line(`  ${"".padEnd(26)} ${link(outcome.hash)}`);
}
line("\nFor comparison, a closing signed in advance without our check, for the sixth account:");
const plain = await app.closeUnchecked(plainClosing);
if (!plain.accepted) failed = true;
evidence.push({
  account: unchecked!.user.keys.publicKey(), case: unchecked!.name, opened: unchecked!.user.openedTx,
  closed: plain.accepted, text: plain.accepted ? "CLOSED, and the user's 1 XLM went to the app" : plain.reason, hash: plain.hash,
});
line(`  ${unchecked!.name.padEnd(26)} ${evidence.at(-1)!.text}`);
if (plain.accepted) line(`  ${"".padEnd(26)} ${link(plain.hash)}`);

const after = await app.lockedXlm();
line(`\nLocked before: ${before} XLM. Locked now: ${after} XLM. The three accounts the network refused to close keep everything they had.`);

await mkdir("evidence", { recursive: true });
await writeFile("evidence/latest-demo.local.json", JSON.stringify(
  { ranAt: new Date().toISOString(), sponsor: app.sponsor.publicKey(), idleSeconds: DEMO_IDLE_SECONDS, before, after, evidence }, null, 2,
));
if (failed || after >= before) {
  line("\nUNEXPECTED RESULT: at least one answer differs from what the README promises.");
  process.exitCode = 1;
}
