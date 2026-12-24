import { DemoApp, type DemoUser, type ResultCodes, type Submission, TESTNET } from "../src/core/index.ts";
import { type Case, CASES } from "./cases.ts";
import { showLocked } from "./locked.ts";

const IDLE_SECONDS = 60;
/** The network measures idle time between ledgers, which are about five seconds apart. */
const LEDGER_SECONDS = 5;

interface Answer {
  label: string;
  verdict: "Closed" | "Refused";
  reason: string;
  meaning: string;
  codes?: string;
  proof: { text: string; href: string };
}

interface UserAccount {
  user: DemoUser;
  /** `performance.now()` when the network last confirmed a transaction by the user. */
  idleSince: number;
  picked?: Case;
  /** Set before sending, so a retry can check whether the first try landed after all. */
  sending?: boolean;
  eventTx?: string;
  /** The network gave its final answer for this account. */
  settled?: boolean;
}

interface Progress { text: string; about: number; since: number }
interface Problem { text: string; retry: () => void }
type Step = () => Promise<void>;

// Everything, test keys included, lives in this object and is gone after a reload.
const state: {
  app?: DemoApp; account?: UserAccount; answer?: Answer;
  busy?: Progress; problem?: Problem; asking: boolean;
} = { asking: false };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const put = (element: Element, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};
const announce = (text: string) => put($("live"), text);
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const txUrl = (hash: string) => `${TESTNET.explorer}/tx/${hash}`;
const accountUrl = (address: string) => `${TESTNET.explorer}/account/${address}`;

// ---- Running steps -------------------------------------------------------

class OutOfTime extends Error {}

function limit<T>(work: Promise<T>, seconds = 75): Promise<T> {
  let timer = 0;
  const alarm = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new OutOfTime()), seconds * 1000);
  });
  return Promise.race([work, alarm]).finally(() => clearTimeout(timer));
}

/** An outage is never shown as a refusal: only `submit` decides what a refusal is. */
function describeProblem(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const unreachable = error instanceof OutOfTime || error instanceof TypeError
    || (typeof error === "object" && error !== null && "response" in error)
    || /timeout|friendbot|network|fetch/i.test(message);
  return unreachable
    ? "Could not reach testnet, so there is no answer yet. This is not a refusal. Try again."
    : `This step did not finish. Try again. Details: ${message}`;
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
      const text = describeProblem(error);
      state.problem = { text, retry: () => void run(...steps.slice(i)) };
      announce(text);
      break;
    }
  }
  state.busy = undefined;
  render();
}

function progress(text: string, about: number): void {
  state.busy = { text, about, since: performance.now() };
  render();
}

// ---- The demo ------------------------------------------------------------

async function setUpApp(): Promise<void> {
  if (state.app) return;
  progress("Setting up a demo wallet app on testnet", 10);
  announce("Setting up a demo wallet app and opening an account, about 20 seconds.");
  const app = new DemoApp(IDLE_SECONDS);
  await limit(app.start());
  state.app = app;
}

async function openUser(): Promise<void> {
  progress("Opening the user's account", 6);
  const user = await limit(state.app!.openUser());
  state.account = { user, idleSince: performance.now() };
}

let locked = 0;
/** The number on screen always comes from the app's account on the network. */
const readLocked = (expectChange: boolean): Step => async () => {
  progress("Reading what the app has locked", 2);
  const before = locked;
  for (let tries = 0; tries < 6; tries++) {
    locked = await limit(state.app!.lockedXlm(), 20);
    if (!expectChange || locked !== before) break;
    await new Promise((done) => setTimeout(done, 1000)); // this Horizon server may be a ledger behind
  }
  void showLocked(locked);
};

async function openAccount(): Promise<void> {
  if (state.busy) return;
  archiveAnswer();
  const firstTime = !state.app;
  state.account = undefined;
  state.asking = false;
  await run(setUpApp, openUser, readLocked(true), async () => {
    announce(`Account opened. The app has ${locked} XLM locked. Now pick what happens to the account.`);
    if (firstTime) $("title").focus({ preventScroll: true });
  });
}

/** Sends the event behind the picked case, once. */
async function sendEvent(): Promise<void> {
  const { app, account } = state;
  const { send, sending } = account!.picked!;
  if (!app || !account || !send || account.eventTx) return;
  progress(sending!, 5);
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
  if (!picked.send || picked.lastMoment) announce(`${picked.label}. You can try to close the account now.`);
  else {
    announce(`${picked.sending}, about 5 seconds.`);
    await run(sendEvent, async () => announce(`${picked.label}: done. You can try to close the account now.`));
  }
  render();
}

async function tryToClose(): Promise<void> {
  const { account } = state;
  if (state.busy || !account?.picked || account.settled) return;
  archiveAnswer();
  state.asking = true;
  announce("Asking the network to close the account, about 7 seconds.");
  const label = account.eventTx && account.picked.lastMoment && idleLeft(account) <= -LEDGER_SECONDS
    ? "Used it, then left it idle" : account.picked.label;
  await run(sendEvent, askNetwork(account, label), async () => {
    if (state.answer?.verdict === "Closed") await readLocked(true)();
  });
}

const askNetwork = (account: UserAccount, label: string): Step => async () => {
  progress("Asking the network to close the account", 7);
  const sweep = await limit(state.app!.close(account.user, true));
  if (sweep.action === "gone") {
    // An earlier try got no reply but reached the ledger.
    const hash = await latestTx(account.user);
    if (!hash) throw new Error("The account is closed, but its transaction is not listed yet.");
    state.answer = closed(account, label, hash);
  } else if (sweep.action === "submitted") {
    state.answer = sweep.result.accepted ? closed(account, label, sweep.result.hash) : refused(account, label, sweep.result);
  } else {
    throw new Error("The signed closings for this account are used up. Open another account.");
  }
  state.asking = false;
  const { verdict, reason, meaning } = state.answer;
  announce(`${verdict}. ${reason} ${meaning}`);
  render();
  $("answer").scrollIntoView({ block: "nearest" });
};

function closed(account: UserAccount, label: string, hash: string): Answer {
  account.settled = true;
  return {
    label, verdict: "Closed",
    reason: "The app's 1.5 XLM is unlocked. It can spend it again.",
    meaning: account.picked?.ifClosed ?? "The account was empty and idle.",
    proof: { text: "View transaction", href: txUrl(hash) },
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
    reason: `${result.reason}.`,
    codes: listCodes(result.codes),
    meaning: tooEarly
      ? "60 idle seconds have not passed. The signed closing is still good, so the app can try again."
      : account.picked!.ifRefused,
    proof: inLedger
      ? { text: "View refused transaction", href: txUrl(result.hash) }
      : { text: "View account, still open", href: accountUrl(account.user.keys.publicKey()) },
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

const idleLeft = (account: UserAccount) => IDLE_SECONDS - (performance.now() - account.idleSince) / 1000;

function link(anchor: HTMLAnchorElement, href?: string, text?: string): void {
  anchor.hidden = !href;
  if (href) anchor.href = href;
  if (text) put(anchor, text);
}

const rows = CASES.map((item) => {
  const row = document.createElement("li");
  const button = Object.assign(document.createElement("button"), { type: "button", textContent: item.label });
  const proof = Object.assign(document.createElement("a"), { target: "_blank", rel: "noreferrer", textContent: "View transaction" });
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

  const progressText = busy && `${busy.text}. ${Math.floor((performance.now() - busy.since) / 1000)} s of about ${busy.about} s.`;
  for (const note of [$("open-note"), $("act-note")]) note.classList.toggle("problem", Boolean(problem));

  const open = $<HTMLButtonElement>("open");
  open.setAttribute("aria-disabled", String(Boolean(busy)));
  put(open, problem ? "Try again" : busy ? "Opening…" : "Open account");
  put($("open-note"), problem?.text ?? progressText ?? "No wallet needed. Takes about 20 seconds.");

  renderAccount(progressText);
  renderAnswer(answer, account);
  link($("source"), state.app && accountUrl(state.app.sponsor.publicKey()));
}

function renderAccount(progressText?: string): void {
  const { account, busy, problem, answer } = state;
  const picked = account?.picked;

  put($("title"), !account ? "Opening another account"
    : !picked ? "What happens to this account?"
    : !account.settled ? "Now the app wants its 1.5 XLM back."
    : answer?.verdict === "Closed" ? "The app got its 1.5 XLM back."
    : "The network kept this account open.");
  put($("opened").firstElementChild!, account
    ? `Account ${short(account.user.keys.publicKey())} is open. The user signed its closing in advance.`
    : "The user signs the closing first, then the app pays to open the account.");
  if (account?.settled && answer?.verdict === "Closed") {
    put($("opened").firstElementChild!, `Account ${short(account.user.keys.publicKey())} was opened, then closed.`);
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

  const act = $<HTMLButtonElement>("act");
  const ready = !busy && Boolean(picked || problem);
  act.setAttribute("aria-disabled", String(!ready));
  put(act, problem ? "Try again" : account?.settled ? "Open another account" : "Try to close");

  $("skip").hidden = Boolean(busy || !account || account.settled || !(problem || answer));

  const left = account ? idleLeft(account) : IDLE_SECONDS;
  $("clock").hidden = Boolean(account?.settled);
  put($("seconds"), String(Math.min(IDLE_SECONDS, Math.max(0, Math.ceil(left)))));
  put($("clock-label"), "idle seconds left");
  $("bar").style.transform = `scaleX(${Math.min(1, Math.max(0, left / IDLE_SECONDS))})`;
  put($("act-note"), problem?.text ?? progressText ?? hint(account, left));
}

function hint(account: UserAccount | undefined, left: number): string {
  if (!account) return "";
  const { picked, settled, eventTx } = account;
  if (settled) return "Try another case with a new account. Takes about 8 seconds.";
  if (!picked) return "Pick one. Payments are sent as real testnet transactions.";
  if (picked.lastMoment && !eventTx) return "The user will send a transaction, then the app tries to close right away.";
  if (left > 0) {
    return state.answer ? "Try again when the clock runs out."
      : "You can press now. The network will say it is too soon.";
  }
  if (left > -LEDGER_SECONDS) return "A few more seconds, so the network's clock passes 60 too.";
  return "60 idle seconds have passed. The answer takes about 7 seconds.";
}

function renderAnswer(answer?: Answer, account?: UserAccount): void {
  const unknown = state.asking && Boolean(state.problem);
  $("answer").dataset.kind = answer ? answer.verdict.toLowerCase() : unknown ? "unknown" : state.asking ? "asking" : "none";
  put($("verdict"), answer?.verdict ?? (unknown ? "No answer yet" : state.asking ? "Asking the network" : ""));
  put($("reason"), answer?.reason ?? (unknown ? "Could not reach testnet. Try again to find out."
    : state.asking ? "This is a real transaction. The answer takes a few seconds."
    : account ? "The network's answer will show up here." : "The network decides if an account may close. Its answers show up here."));
  put($("meaning"), answer?.meaning ?? "");
  put($("codes"), answer?.codes ?? "");
  link($("proof"), answer?.proof.href, answer?.proof.text);
}

$("open").addEventListener("click", () => {
  if (state.problem) state.problem.retry();
  else void openAccount();
});
$("act").addEventListener("click", () => {
  if (state.busy) return;
  if (state.problem) state.problem.retry();
  else if (state.account?.settled) void openAccount();
  else void tryToClose();
});

$("skip").addEventListener("click", () => {
  $("act").focus(); // this button hides itself
  void openAccount();
});

let clockDone = false;
setInterval(() => {
  render();
  const { account } = state;
  const done = Boolean(account && !account.settled && idleLeft(account) <= -LEDGER_SECONDS);
  if (done && !clockDone) announce("60 idle seconds have passed.");
  clockDone = done;
}, 250);
render();
