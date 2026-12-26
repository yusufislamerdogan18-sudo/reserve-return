import {
  DEMO_IDLE_SECONDS, DemoApp, type DemoUser, findAccount, MAINNET_HORIZON, type ResultCodes, type Submission, TESTNET,
} from "../src/core/index.ts";
import { type Case, CASES } from "./cases.ts";
import { showLocked } from "./locked.ts";
import "./mainnet.ts";
import { isOutage, limit, messageOf, OutOfTime } from "./outage.ts";

/** Average time between two testnet ledgers. */
const LEDGER_SECONDS = 5;
/** Testnet is called slow when one reply takes this long. Replies normally take up to 10 seconds, but a step can need several. */
const SLOW_REPLY_SECONDS = 15;
/** A step that gets its replies but still drags on is called slow after this long. */
const SLOW_STEP_SECONDS = 30;

interface Answer {
  label: string;
  verdict: "Closed" | "Refused" | "Open again";
  reason: string;
  meaning: string;
  codes?: string;
  proof: { text: string; href: string };
  /** Where the rule behind the answer is written down. */
  rule?: { text: string; href: string };
  /** Refused only because the clock was still running. Replaces `meaning` once it has run out. */
  onceIdle?: string;
}

interface UserAccount {
  user: DemoUser;
  /** `performance.now()` when the network last confirmed a transaction by the user. */
  idleSince: number;
  picked?: Case;
  /** Set before sending, so a retry can check whether the first try landed after all. */
  sending?: boolean;
  eventTx?: string;
  /** Ask the network as soon as the clock runs out. */
  armed?: boolean;
  /** The network gave its final answer for this account. */
  settled?: boolean;
  closedTx?: string;
  /** "What if the user comes back?" was asked: a contract pays the closed address. */
  back?: {
    /** The payment in progress. Kept when we stop waiting, so a retry joins it instead of paying twice. */
    paying?: Promise<string>;
    /** A payment was started and its result is not known yet. */
    unknown?: boolean;
    tx?: string;
  };
}

/** `usual` is how many seconds the step normally stays under. `ifUnreachable` says what is known and unknown when testnet does not reply to this step. */
interface Progress { text: string; usual: number; ifUnreachable: string; since: number }
interface Problem { text: string; retry: () => void }
type Step = () => Promise<void>;

// Everything, test keys included, lives in this object and is gone after a reload.
const state: {
  app?: DemoApp; account?: UserAccount; answer?: Answer;
  /** The opening call in progress. Kept when we stop waiting, so a retry joins it instead of starting a second one. */
  opening?: Promise<DemoUser>;
  /** An opening was started and its result is not known yet. */
  openingUnknown?: boolean;
  busy?: Progress; problem?: Problem; asking: boolean;
  /** XLM the app has locked, as last read from the network. `stale` until it is read again after a change. */
  locked: number; stale: boolean;
} = { asking: false, locked: 0, stale: false };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const put = (element: Element, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};
const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));
const announce = (text: string) => put($("live"), text);
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const txUrl = (hash: string) => `${TESTNET.explorer}/tx/${hash}`;
const accountUrl = (address: string) => `${TESTNET.explorer}/account/${address}`;

// ---- Running steps -------------------------------------------------------

/** The step has a known, final result. The message says it in full. */
class DidNotHappen extends Error {}

/** An outage is never shown as a refusal: only `submit` decides what a refusal is. */
function describeProblem(error: unknown, ifUnreachable = "Could not reach testnet."): string {
  if (error instanceof DidNotHappen) return `${error.message} Try again.`;
  return isOutage(error)
    ? `${ifUnreachable} Try again.`
    : `This step did not finish. Try again. Details: ${messageOf(error)}`;
}

/** Runs one chain of steps at a time. After a failure, trying again resumes at the step that failed. */
async function run(...steps: Step[]): Promise<void> {
  if (state.busy) return;
  state.problem = undefined;
  for (const [i, step] of steps.entries()) {
    try {
      await step();
    } catch (error) {
      console.warn(error);
      const text = describeProblem(error, currentStep()?.ifUnreachable);
      state.problem = { text, retry: () => void run(...steps.slice(i)) };
      announce(text);
      break;
    }
  }
  state.busy = undefined;
  render();
}

const currentStep = (): Progress | undefined => state.busy;

function progress(text: string, usual: number, ifUnreachable: string): void {
  state.busy = { text, usual, ifUnreachable, since: performance.now() };
  render();
}

// ---- The demo ------------------------------------------------------------

async function setUpApp(): Promise<void> {
  if (state.app) return;
  progress("Setting up a demo wallet app on testnet", 18, "Could not reach testnet.");
  announce("Setting up a demo wallet app and opening an account, about 20 seconds.");
  const app = new DemoApp();
  await limit(app.start());
  state.app = app;
}

async function openUser(): Promise<void> {
  const unknown = "Could not reach testnet, so it is not known yet if the account opened.";
  if (state.openingUnknown) {
    progress("Checking if the last opening went through, before starting another", 30, unknown);
    announce("Checking if the last opening went through, up to 30 seconds.");
  } else progress("Opening the user's account", 12, unknown);
  state.openingUnknown = true;
  if (!state.opening) {
    state.opening = state.app!.openUser();
    state.opening.catch((error) => {
      state.opening = undefined;
      state.openingUnknown = isOutage(error);
    });
  }
  const user = await limit(state.opening);
  state.opening = undefined;
  state.openingUnknown = false;
  state.account = { user, idleSince: performance.now() };
  state.stale = true;
}

/** The number on screen always comes from the app's account on the network. */
const readLocked = (change: "open" | "closed"): Step => async () => {
  progress("Reading the new locked amount", 6, `The account is ${change}, but the new locked amount could not be read.`);
  const before = state.locked;
  for (let tries = 0; tries < 6; tries++) {
    state.locked = await limit(state.app!.lockedXlm(), 20);
    if (state.locked !== before) break;
    await wait(1); // this Horizon server may be a ledger behind
  }
  state.stale = false;
  void showLocked(state.locked);
};

async function openAccount(): Promise<void> {
  if (state.busy) return;
  archiveAnswer();
  const firstTime = !state.app;
  // For the keyboard: the next choice, what happens to the account, comes right after the title.
  if (document.activeElement === $("act")) $("title").focus({ preventScroll: true });
  state.account = undefined;
  state.asking = false;
  await run(setUpApp, openUser, readLocked("open"), async () => {
    announce(`Account opened. The app has ${state.locked} XLM locked. Now pick what happens to the account.`);
    if (firstTime || document.activeElement === document.body) $("title").focus({ preventScroll: true });
  });
}

/** Sends the event behind the picked case, once. */
async function sendEvent(): Promise<void> {
  const { app, account } = state;
  const { send, sending, sent } = account!.picked!;
  if (!app || !account || !send || account.eventTx) return;
  progress(sending!, 12, `Could not reach testnet, so it is not known yet if the ${sent} arrived.`);
  const landed = account.sending ? await latestTx(account.user) : undefined;
  account.sending = true;
  account.eventTx = landed && landed !== account.user.openedTx ? landed : await limit(send(app, account.user));
  if (account.picked!.lastMoment) account.idleSince = performance.now();
}

async function latestTx(user: DemoUser): Promise<string | undefined> {
  const page = state.app!.server.transactions().forAccount(user.keys.publicKey()).order("desc").limit(1).call();
  return (await limit(page, 20)).records[0]?.hash;
}

async function pick(picked: Case): Promise<void> {
  const { account } = state;
  if (state.busy || state.problem || !account || account.picked) return;
  account.picked = picked;
  if (!picked.send || picked.lastMoment) announce(`${picked.label}. You can close the account next.`);
  else {
    announce(`${picked.sending}, about ${picked.seconds ?? 6} seconds.`);
    await run(sendEvent, async () => announce(`${picked.label}: done. ${picked.outcome ? `${picked.outcome} ` : ""}You can close the account next.`));
  }
  render();
}

/** Closes the account, waiting for the idle time first unless `rightNow`. */
async function tryToClose(rightNow: boolean): Promise<void> {
  const { account } = state;
  if (state.busy || !account?.picked || account.settled) return;
  if (!rightNow && idleLeft(account) > 0) {
    account.armed = true;
    announce("The app will ask the network when the clock runs out.");
    return render();
  }
  if (!rightNow) account.armed = false;
  archiveAnswer();
  const label = !rightNow && account.picked.lastMoment ? "Used it, then left it idle" : account.picked.label;
  await run(sendEvent, rightNow ? async () => {} : waitForLedger(account), askNetwork(account, label), async () => {
    if (state.answer?.verdict === "Closed") await readLocked("closed")();
  });
}

/**
 * Both limits run on the network's clock, not on this computer's:
 * the idle time, and the ledger a new account has to reach before Stellar can merge it (op_seq_num_too_far).
 */
const waitForLedger = ({ user }: UserAccount): Step => async () => {
  const ifUnreachable = "Could not reach testnet. The closing was not sent yet.";
  progress("Checking testnet's own clock", 6, ifUnreachable);
  const { server } = state.app!;
  const { sequence_time } = await limit(server.loadAccount(user.keys.publicKey()), 20);
  const firstLedger = Number(BigInt(user.record.openedAt) >> 32n);
  const giveUpAt = performance.now() + 90_000;
  for (let first = true; performance.now() < giveUpAt; first = false) {
    const latest = (await limit(server.ledgers().order("desc").limit(1).call(), 20)).records[0]!;
    const idleLeft = DEMO_IDLE_SECONDS - (Date.parse(latest.closed_at) / 1000 - Number(sequence_time));
    const youngFor = (firstLedger - latest.sequence) * LEDGER_SECONDS;
    if (idleLeft <= 0 && youngFor <= 0) return;
    if (first) {
      progress(youngFor > idleLeft ? "Stellar keeps a new account open a little longer" : "Waiting for testnet's own clock",
        Math.max(youngFor, idleLeft) + LEDGER_SECONDS, ifUnreachable);
    }
    await wait(1);
  }
  throw new OutOfTime();
};

const askNetwork = (account: UserAccount, label: string): Step => async () => {
  state.asking = true;
  announce("Asking the network to close the account, usually under 12 seconds.");
  progress("Asking the network to close the account", 12,
    "Could not reach testnet, so there is no answer yet. This is not a refusal.");
  const sweep = await limit(state.app!.close(account.user, true));
  if (sweep.action === "gone") {
    // An earlier try got no reply but reached the ledger.
    const hash = await latestTx(account.user);
    if (!hash) throw new Error("The account is closed, but its transaction is not listed yet.");
    state.answer = closed(account, label, hash);
  } else if (sweep.action === "submitted") {
    state.answer = sweep.result.accepted ? closed(account, label, sweep.result.hash) : refused(account, label, sweep.result);
  } else if (sweep.action === "app-not-ready") {
    throw new Error(sweep.reason);
  } else {
    throw new Error("The signed closings for this account are used up. Open another test account.");
  }
  state.asking = false;
  const { verdict, reason, meaning } = state.answer;
  announce(`${verdict}. ${reason} ${meaning}`);
  render();
  $("answer").scrollIntoView({ block: "nearest" });
};

/** Asks what happens if the user comes back after the closing. Does not touch the app's side of the demo. */
async function bringUserBack(): Promise<void> {
  const { account } = state;
  if (state.busy || !account?.closedTx || account.back?.tx || (state.problem && !account.back)) return;
  account.back ??= {};
  await run(payClosedAddress(account));
}

const payClosedAddress = (account: UserAccount): Step => async () => {
  const app = state.app!, back = account.back!;
  const noResult = "Testnet gave no result, so it is not known yet if the payment arrived.";
  let hash: string | undefined;
  if (back.unknown) {
    progress("Checking if the last payment arrived, before sending another", 12, noResult);
    announce("Checking if the last payment arrived, before sending another.");
    if (!back.paying) hash = await arrivedPayment(account);
  } else {
    progress("A contract is sending 2 XLM to the closed address", 12, noResult);
    announce("A contract is sending 2 XLM to the closed address, usually under 12 seconds.");
  }
  if (!hash) {
    back.unknown = true;
    if (!back.paying) {
      back.paying = app.contractPays(account.user.keys.publicKey(), 2);
      back.paying.catch(() => { back.paying = undefined; });
    }
    hash = await limit(back.paying).catch((error) => {
      const message = messageOf(error);
      if (message.endsWith("NOT_FOUND")) throw new OutOfTime(); // sent, but no ledger showed it in time
      if (!message.endsWith("FAILED")) throw error;
      back.unknown = false;
      throw new DidNotHappen("The payment failed on the network, so the account is still closed.");
    });
  }
  back.unknown = false;
  back.tx = hash;
  archiveAnswer();
  state.answer = openAgain(hash);
  const { verdict, reason, meaning } = state.answer;
  announce(`${verdict}. ${reason} ${meaning}`);
  if (document.activeElement === $("back")) $("act").focus({ preventScroll: true }); // that button goes away
  render();
  $("answer").scrollIntoView({ block: "nearest" });
};

/** The payment whose reply got lost, if it reached the ledger after all. */
async function arrivedPayment({ user, closedTx }: UserAccount): Promise<string | undefined> {
  if (!await limit(findAccount(state.app!.server, user.keys.publicKey()), 20)) return undefined;
  const hash = await latestTx(user);
  if (!hash || hash === closedTx) throw new Error("The account is open again, but the payment is not listed yet.");
  return hash;
}

const openAgain = (hash: string): Answer => ({
  label: "User came back", verdict: "Open again",
  reason: "Same key, same address. The user can use the account again.",
  meaning: "A contract sent 2 XLM to the closed address, and the network opened the account by itself. "
    + "This is new in 2026, with Protocol 26. Nobody sponsors the account this time: 1 XLM of the payment stays in it as its reserve.",
  proof: { text: "View payment", href: txUrl(hash) },
  rule: { text: "Read the rule, CAP-73", href: "https://github.com/stellar/stellar-protocol/blob/master/core/cap-0073.md" },
});

function closed(account: UserAccount, picked: string, hash: string): Answer {
  // A slow network can let the idle time pass before the closing arrives.
  const label = account.picked?.lastMoment ? "Used it, then left it idle" : picked;
  account.settled = true;
  account.closedTx = hash;
  state.stale = true;
  return {
    label, verdict: "Closed",
    reason: "The app's 1.5 XLM is unlocked. It can spend it again.",
    meaning: account.picked?.ifClosed ?? "The account was empty and idle.",
    proof: { text: "View closing", href: txUrl(hash) },
  };
}

function refused(account: UserAccount, label: string, result: Extract<Submission, { accepted: false }>): Answer {
  // Codes per operation mean the closing ran and failed in a ledger. Without them it never got in.
  const inLedger = Boolean(result.codes.operations?.length);
  account.settled = inLedger;
  const tooRecent = result.codes.inner_transaction === "tx_bad_minseq_age_or_gap";
  const tooEarly = tooRecent && !account.picked!.lastMoment;
  // The network's clock wins: a closing whose reply got lost also counts as activity.
  if (tooRecent && idleLeft(account) <= 0) account.idleSince = performance.now();
  return {
    label: tooEarly ? `${label}, tried too early` : label,
    verdict: "Refused",
    reason: `${result.reason.replace(state.app!.dollar.code, "test dollars")}.`,
    codes: listCodes(result.codes),
    meaning: tooEarly ? "It was too soon. The signed closing is still good for later." : account.picked!.ifRefused,
    onceIdle: tooRecent ? "That was before the clock ran out. The app can ask again now." : undefined,
    proof: inLedger
      ? { text: "View refused closing", href: txUrl(result.hash) }
      : { text: "View account", href: accountUrl(account.user.keys.publicKey()) },
  };
}

function listCodes({ transaction, inner_transaction, operations = [] }: ResultCodes): string {
  const passed = operations.filter((code) => code === "op_success").length;
  const failed = operations.filter((code) => code !== "op_success");
  return [transaction, inner_transaction, passed && `${passed} × op_success`, ...failed].filter(Boolean).join(", ");
}

function archiveAnswer(): void {
  const { answer } = state;
  if (!answer) return;
  state.answer = undefined;
  const row = document.createElement("li");
  row.dataset.kind = answer.verdict.toLowerCase();
  const verdict = Object.assign(document.createElement("b"), { textContent: answer.verdict });
  const label = Object.assign(document.createElement("span"), { textContent: answer.label });
  const proof = Object.assign(document.createElement("a"), {
    textContent: "View", href: answer.proof.href, target: "_blank", rel: "noreferrer",
  });
  proof.setAttribute("aria-label", `${answer.proof.text}: ${answer.label}`);
  row.append(label, verdict, proof);
  $("history").prepend(row);
  $("past").hidden = false;
}

// ---- Drawing the state ---------------------------------------------------

const idleLeft = (account: UserAccount) => DEMO_IDLE_SECONDS - (performance.now() - account.idleSince) / 1000;

function link(anchor: HTMLAnchorElement, href?: string, text?: string): void {
  anchor.hidden = !href;
  if (href) anchor.href = href;
  if (text) put(anchor, text);
}

const rows = CASES.map((item) => {
  const row = document.createElement("li");
  const button = Object.assign(document.createElement("button"), { type: "button", textContent: item.label });
  const proof = Object.assign(document.createElement("a"), { target: "_blank", rel: "noreferrer", textContent: `View ${item.sent}` });
  button.addEventListener("click", () => void pick(item));
  row.append(button, proof);
  $("cases").append(row);
  return { item, row, button, proof };
});

function render(): void {
  const { account, busy, problem, answer } = state;
  const started = document.body.dataset.stage === "account" || Boolean(account);
  document.body.dataset.stage = started ? "account" : "intro";
  $("intro").hidden = started;
  $("account").hidden = !started;
  $("tagline").hidden = !started;

  const progressText = busy && describeProgress(busy);
  for (const note of [$("open-note"), $("act-note")]) note.classList.toggle("problem", Boolean(problem));

  const open = $<HTMLButtonElement>("open");
  open.setAttribute("aria-disabled", String(Boolean(busy)));
  put(open, problem ? "Try again" : busy ? "Opening…" : "Open a test account");
  put($("open-note"), problem?.text ?? progressText ?? "No wallet needed. Open and close an account in about 1 minute.");

  renderAccount(progressText);
  renderAnswer(answer, account);
  link($("source"), state.app && accountUrl(state.app.sponsor.publicKey()));
  $("locked").classList.toggle("stale", state.stale);
  // The button that was pressed may be gone now, on a phone even its whole step.
  const focused = document.activeElement as HTMLElement | null;
  if (started && focused && focused !== document.body && !focused.offsetParent) $("title").focus({ preventScroll: true });
  put($("locked-label"), !state.stale ? "XLM the app has locked" : problem ? "XLM the app had locked before" : "XLM the app has locked, updating");
}

const secondsSpent = (step: Progress) => Math.floor((performance.now() - step.since) / 1000);

let lastReplyAt = 0;
new PerformanceObserver((list) => {
  for (const { name, startTime, duration } of list.getEntries()) {
    if (!name.startsWith(MAINNET_HORIZON)) lastReplyAt = Math.max(lastReplyAt, startTime + duration);
  }
}).observe({ type: "resource" });

const isSlow = (step?: Progress) => Boolean(step && (
  performance.now() - Math.max(step.since, lastReplyAt) >= SLOW_REPLY_SECONDS * 1000
  || secondsSpent(step) >= Math.max(step.usual, SLOW_STEP_SECONDS)));

function describeProgress(step: Progress): string {
  const seconds = secondsSpent(step);
  if (isSlow(step)) return `Testnet is slow. ${step.text}, ${seconds}\u00a0s so far.`;
  return `${step.text}. ${seconds}\u00a0s${seconds < step.usual ? `, usually under ${step.usual}\u00a0s` : " so far"}.`;
}

function renderAccount(progressText?: string): void {
  const { account, busy, problem, answer } = state;
  const picked = account?.picked, back = account?.back;
  const isClosed = Boolean(account?.closedTx);
  // Only the user's return is stuck then. The main button stays free for the next account.
  const backProblem = Boolean(problem && back && !back.tx);

  put($("title"), !account ? "Opening another test account"
    : !picked ? "What happens to this account?"
    : !account.settled ? "Now the app wants its 1.5 XLM back."
    : back?.tx ? "The user's address is open again."
    : isClosed ? "The app got its 1.5 XLM back."
    : "The network kept this account open.");
  $("account").dataset.step = !account ? "opening" : !picked ? "choose" : account.settled ? "settled" : "picked";
  $("signed").hidden = !account || isClosed;
  put($("opened").firstElementChild!, account
    ? `Account ${short(account.user.keys.publicKey())} is open.`
    : "The user signs the closing first, then the app pays to open the account.");
  if (account && isClosed) {
    put($("opened").firstElementChild!, `Account ${short(account.user.keys.publicKey())} was opened, then closed${back?.tx ? ", then opened again" : ""}.`);
  }
  link($("opened").querySelector("a")!, account && txUrl(account.user.openedTx));

  for (const { item, row, button, proof } of rows) {
    const chosen = picked === item;
    row.classList.toggle("chosen", chosen);
    button.setAttribute("aria-disabled", String(!account || Boolean(busy) || Boolean(picked)));
    if (chosen) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
    link(proof, chosen && account?.eventTx ? txUrl(account.eventTx) : undefined);
  }

  const left = account ? idleLeft(account) : DEMO_IDLE_SECONDS;
  const waiting = Boolean(picked && left > 0 && !(picked.lastMoment && !account?.eventTx));
  const act = $<HTMLButtonElement>("act");
  act.setAttribute("aria-disabled", String(Boolean(busy) || !(picked || problem) || Boolean(account?.armed && !problem)));
  put(act, problem && !backProblem ? "Try again"
    : account?.settled ? "Open another test account"
    : account?.armed ? "Waiting for the clock"
    : waiting ? "Close when time is up"
    : "Try to close");

  const backButton = $<HTMLButtonElement>("back");
  backButton.hidden = !isClosed || Boolean(back?.tx) || Boolean(problem && !backProblem);
  backButton.setAttribute("aria-disabled", String(Boolean(busy)));
  put(backButton, backProblem ? "Try the payment again" : "What if the user comes back?");

  $("early").hidden = Boolean(busy || problem || answer || !waiting);
  $("skip").hidden = Boolean(busy || !account || backProblem || !(problem || (answer && !account.settled)));

  $("more").hidden = !account?.settled;

  $("clock").hidden = Boolean(account?.settled);
  put($("seconds"), String(Math.min(DEMO_IDLE_SECONDS, Math.max(0, Math.ceil(left)))));
  put($("clock-label"), "idle seconds left");
  $("bar").style.transform = `scaleX(${Math.min(1, Math.max(0, left / DEMO_IDLE_SECONDS))})`;
  put($("act-note"), problem?.text ?? progressText ?? hint(account, left));
}

function hint(account: UserAccount | undefined, left: number): string {
  if (!account) return "";
  const { picked, settled, eventTx, armed } = account;
  const outcome = eventTx && picked?.outcome ? `${picked.outcome} ` : "";
  if (settled) return "Try another case with a new account.";
  if (!picked) return "Pick one. Payments are sent as real testnet transactions.";
  if (picked.lastMoment && !eventTx) return "The user will send a transaction, then the app tries to close right away.";
  if (left > 0) return outcome + (armed ? "The app asks by itself when the clock runs out." : "The account has to stay idle until the clock runs out.");
  return `${outcome}${DEMO_IDLE_SECONDS} idle seconds have passed. The app can ask the network now.`;
}

function renderAnswer(answer?: Answer, account?: UserAccount): void {
  const unknown = state.asking && Boolean(state.problem);
  $("answer").dataset.kind = answer ? answer.verdict.toLowerCase() : unknown ? "unknown" : state.asking ? "asking" : "none";
  put($("verdict"), answer?.verdict ?? (unknown ? "No answer yet" : state.asking ? "Asking the network" : ""));
  put($("reason"), answer?.reason ?? (unknown ? "Could not reach testnet. Try again to find out."
    : state.asking && isSlow(state.busy) ? "Testnet is slow. There is no answer yet."
    : state.asking ? "This is a real transaction. The answer takes a few seconds."
    : account ? "The network's answer will show up here." : "The network decides if an account may close. Its answers show up here."));
  const idle = Boolean(account && idleLeft(account) <= 0);
  put($("meaning"), (idle && answer?.onceIdle) || (answer?.meaning ?? ""));
  put($("codes"), answer?.codes ?? "");
  link($("proof"), answer?.proof.href, answer?.proof.text);
  link($("rule"), answer?.rule?.href, answer?.rule?.text);
}

$("open").addEventListener("click", () => {
  if (state.problem) state.problem.retry();
  else void openAccount();
});
$("act").addEventListener("click", () => {
  if (state.busy) return;
  if (state.problem && !state.account?.back) state.problem.retry();
  else if (state.account?.settled) void openAccount();
  else void tryToClose(Boolean(state.account?.picked?.lastMoment && !state.account.eventTx));
});
$("back").addEventListener("click", () => void bringUserBack());
$("early").addEventListener("click", () => {
  $("act").focus(); // this button hides itself
  void tryToClose(true);
});

$("skip").addEventListener("click", () => {
  $("act").focus(); // this button hides itself
  void openAccount();
});

let clockDone = false;
setInterval(() => {
  render();
  const { account } = state;
  const done = Boolean(account && !account.settled && idleLeft(account) <= 0);
  if (done && account?.armed && !state.problem) void tryToClose(false);
  else if (done && !clockDone && !state.busy) announce(`${DEMO_IDLE_SECONDS} idle seconds have passed.`);
  clockDone = done;
}, 250);
put($("scale"), `${DEMO_IDLE_SECONDS} seconds here, 90 days in real use`);
render();
