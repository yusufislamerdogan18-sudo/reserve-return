/** One reserve entry on Stellar: 0.5 XLM. An account opened by the demo uses three. */
const RESERVE = 0.5;
const PER_ACCOUNT = 3;
const STEP_MS = 150;

const amount = document.getElementById("amount")!;
const blocks = document.getElementById("blocks")!;
const calm = window.matchMedia("(prefers-reduced-motion: reduce)");

let shown = 0; // blocks on screen
let wanted = 0;
let moving = false;

addAccount();

/** Shows the amount at once, then moves the blocks one by one so the eye can follow the change. */
export async function showLocked(xlm: number): Promise<void> {
  amount.textContent = xlm === 0 ? "0" : xlm.toFixed(1);
  amount.classList.toggle("long", xlm >= 10);
  wanted = Math.round(xlm / RESERVE);
  if (moving) return;
  moving = true;
  while (shown !== wanted) {
    if (wanted > shown) fill(shown++);
    else empty(--shown);
    if (!calm.matches) await new Promise((done) => setTimeout(done, STEP_MS));
  }
  moving = false;
}

/** Each account is a group of three slots. More accounts share the same space in more rows. */
function addAccount(): void {
  const account = document.createElement("span");
  for (let i = 0; i < PER_ACCOUNT; i++) account.append(document.createElement("span"));
  blocks.append(account);
  arrange();
}

function arrange(): void {
  const accounts = blocks.children.length;
  const rows = accounts <= 3 ? 1 : accounts <= 8 ? 2 : 3;
  blocks.style.setProperty("--columns", String(Math.ceil(accounts / rows)));
}

function slotAt(index: number): Element {
  const account = Math.floor(index / PER_ACCOUNT);
  while (blocks.children.length <= account) addAccount();
  return blocks.children[account]!.children[index % PER_ACCOUNT]!;
}

function fill(index: number): void {
  slotAt(index).replaceChildren(document.createElement("i"));
}

function empty(index: number): void {
  const slot = slotAt(index);
  const block = slot.firstElementChild;
  const leave = () => {
    slot.replaceChildren();
    const account = slot.parentElement!;
    if (blocks.children.length > 1 && !account.querySelector("i")) {
      account.remove();
      arrange();
    }
  };
  if (calm.matches || !block) return leave();
  block.classList.add("leaving");
  block.addEventListener("animationend", leave, { once: true });
}
