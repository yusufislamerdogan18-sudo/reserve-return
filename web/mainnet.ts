import { Horizon, NotFoundError, StrKey } from "@stellar/stellar-sdk";
import { MAINNET_HORIZON, type Report, sampleSponsor } from "../src/core/index.ts";
import { isOutage, limit, messageOf } from "./outage.ts";

/** Reads mainnet and sends nothing. Shares no state with the testnet demo. */
const server = new Horizon.Server(MAINNET_HORIZON);
/** A check takes about 6 seconds. */
const USUAL_SECONDS = 10;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = $<HTMLInputElement>("sponsor");
const button = $<HTMLButtonElement>("sponsor-check");
const status = $("sponsor-status");
const result = $("sponsor-result");

const announce = (text: string) => { $("live").textContent = text; };
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const number = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n < 1000 ? 1 : 0 });
/** 0% and 100% are kept for "none" and "all". */
const share = (count: number, total: number) =>
  `${count === 0 || count === total ? (100 * count) / total : Math.min(99, Math.max(1, Math.round((100 * count) / total)))}%`;

/** Accepts an address inside a link too. Throws a sentence for the reader if there is none. */
function readAddress(text: string): string {
  const typed = text.trim();
  if (!typed) throw new Error("Paste an address first.");
  if (StrKey.isValidEd25519SecretSeed(typed)) {
    input.value = "";
    throw new Error("That was a secret key, not an address. Never paste it into a website.");
  }
  const address = typed.match(/\bG[A-Z2-7]{55}\b/)?.[0];
  if (!address) throw new Error("This is not a Stellar address. An address starts with G and has 56 characters.");
  if (!StrKey.isValidEd25519PublicKey(address)) throw new Error("This address has a typo in it. Copy it again.");
  return address;
}

async function sentencesFor(address: string): Promise<string[]> {
  const { num_sponsoring } = await server.loadAccount(address);
  if (num_sponsoring === 0) return [`${short(address)} does not pay for any other account on mainnet.`, "Paste the address your app opens accounts with."];
  const report = await sampleSponsor(server, address).catch((error) => {
    // Horizon searches all accounts for the ones this address pays for, and gives up when they are rare.
    if (error?.response?.status === 503) return undefined;
    throw error;
  });
  if (report?.sampled) return describe(report);
  return [
    `${short(address)} has locked ${number(num_sponsoring * 0.5)} XLM on mainnet.`,
    "The public server listed no accounts behind it, so there is no estimate. That happens when there are few of them, or none.",
    "If this address pays for many accounts, try again in a minute.",
  ];
}

function describe({ sponsor, lockedXlm, sampled, counts, noOtherKey }: Report): string[] {
  const unused = counts["empty and idle"] + counts["idle, token crumbs only"];
  return [
    `${short(sponsor)} has locked ${number(lockedXlm)} XLM for other accounts.`,
    `${share(unused, sampled)} of them have been idle for 90 days and hold at most 0.01 of each asset.`,
    `${share(noOtherKey, sampled)} have no other key that could close them.${noOtherKey < sampled ? " Other keys can already close the rest." : ""}`,
    `An estimate from ${number(sampled)} of these accounts, picked at random just now.`,
  ];
}

function describeProblem(error: unknown): string {
  if (error instanceof NotFoundError) return "There is no account with this address on mainnet. A testnet address does not work here.";
  return isOutage(error)
    ? "Could not read mainnet, so there is no result for this address. Try again in a minute."
    : `This check did not finish. Try again. Details: ${messageOf(error)}`;
}

function say(text: string, problem = false): void {
  status.textContent = text;
  status.classList.toggle("problem", problem);
}

async function check(): Promise<void> {
  result.replaceChildren();
  input.removeAttribute("aria-invalid");
  let address: string;
  try {
    address = readAddress(input.value);
  } catch (error) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
    say(messageOf(error), true);
    return announce(messageOf(error));
  }
  const since = performance.now();
  const showProgress = () => {
    const seconds = Math.floor((performance.now() - since) / 1000);
    say(`Reading mainnet. ${seconds}\u00a0s${seconds < USUAL_SECONDS ? `, usually under ${USUAL_SECONDS}\u00a0s` : " so far"}.`);
  };
  button.setAttribute("aria-disabled", "true");
  showProgress();
  announce("Reading mainnet, about 6 seconds.");
  const ticking = setInterval(showProgress, 250);
  try {
    const sentences = await limit(sentencesFor(address));
    result.replaceChildren(...sentences.map((textContent) => Object.assign(document.createElement("p"), { textContent })));
    say("");
    announce(sentences.join(" "));
  } catch (error) {
    if (!(error instanceof NotFoundError)) console.warn(error);
    say(describeProblem(error), true);
    announce(describeProblem(error));
  } finally {
    clearInterval(ticking);
    button.removeAttribute("aria-disabled");
  }
}

$("sponsor-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (button.getAttribute("aria-disabled") !== "true") void check();
});
input.addEventListener("focus", () => input.select()); // so that pasting replaces the example
