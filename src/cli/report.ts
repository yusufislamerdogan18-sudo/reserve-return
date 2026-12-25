import { Horizon, StrKey } from "@stellar/stellar-sdk";
import { MAINNET_HORIZON, sampleSponsor } from "../core/index.ts";

const sponsor = process.argv[2];
if (!sponsor || !StrKey.isValidEd25519PublicKey(sponsor)) {
  console.error("Usage: npm run report -- <mainnet address of an app that sponsors accounts>");
  process.exit(1);
}
const report = await sampleSponsor(new Horizon.Server(MAINNET_HORIZON), sponsor);
console.log(`Mainnet, read-only, ${new Date().toISOString()}`);
console.log(`Sponsor ${report.sponsor}`);
console.log(`Locked: ${report.lockedXlm.toLocaleString("en-US")} XLM in ${report.reserves.toLocaleString("en-US")} reserves`);
console.log(`Random sample of ${report.sampled} accounts it pays for:`);
for (const [kind, count] of Object.entries(report.counts)) {
  console.log(`  ${kind.padEnd(24)} ${String(count).padStart(4)}  ${report.sampled ? Math.round((100 * count) / report.sampled) : 0}%`);
}
console.log("Empty: at most 0.01 XLM, no tokens, no other entries. Crumbs: at most 0.01 of a token as well.");
console.log("An estimate from a sample. Reserve Return cannot free these: it works for accounts opened with it.");
