/** Read-only look at mainnet: one sponsor, or a random sample of the whole network. */
import { Horizon, StrKey } from "@stellar/stellar-sdk";
import { MAINNET_HORIZON, sampleNetwork, sampleSponsor } from "../core/index.ts";

const sponsor = process.argv[2];
if (sponsor && !StrKey.isValidEd25519PublicKey(sponsor)) {
  console.error("Usage: npm run report [-- <mainnet address of an app that sponsors accounts>]");
  process.exit(1);
}
const server = new Horizon.Server(MAINNET_HORIZON);
const number = (n: number) => Math.round(n).toLocaleString("en-US");
console.log(`Mainnet, read-only, ${new Date().toISOString()}`);
if (sponsor) {
  const report = await sampleSponsor(server, sponsor).catch((error) => {
    if (error?.response?.status !== 503) throw error;
    console.error("The public server gave up listing the accounts of this sponsor. That happens when it pays for only a few.");
    process.exit(1);
  });
  const share = (count: number) => `${report.sampled ? Math.round((100 * count) / report.sampled) : 0}%`;
  console.log(`Sponsor ${report.sponsor}`);
  console.log(`Locked: ${number(report.lockedXlm)} XLM in ${number(report.reserves)} reserves`);
  console.log(`Random sample of ${report.sampled} accounts it pays for:`);
  for (const [kind, count] of Object.entries(report.counts)) {
    console.log(`  ${kind.padEnd(24)} ${String(count).padStart(4)}  ${share(count)}`);
  }
  console.log(`No key other than the account's own can close ${share(report.noOtherKey)} of them.`);
} else {
  const report = await sampleNetwork(server);
  console.log(`Random sample of ${number(report.sampled)} of the ${number(report.holders)} accounts that can hold USDC.`);
  console.log("Accounts an app pays for, unused for 90 days, at most crumbs left, and no other key can close them:");
  console.log(`  about ${number(report.unused)} (give or take ${number(report.error)}), with about ${number(report.unusedXlm)} XLM locked`);
  console.log(`  ${Math.round(100 * report.largest.share)}% of them were opened by one app: ${report.largest.sponsor}`);
  console.log(`  about ${number(report.recent.unused)} were opened in the last 12 months, ${Math.round(100 * report.recent.largestShare)}% of these by that same app;`);
  console.log(`  the ones in this sample were paid for by ${report.recent.sponsors} different accounts`);
}
console.log("Empty: at most 0.01 XLM, no tokens, no other entries. Crumbs: at most 0.01 of a token as well.");
console.log("An estimate from a sample. Reserve Return cannot free these unless their users come back and sign.");
