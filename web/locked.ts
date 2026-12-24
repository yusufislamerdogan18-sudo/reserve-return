/** One reserve entry on Stellar: 0.5 XLM. An account opened by the demo uses three. */
const RESERVE = 0.5;
const PER_ACCOUNT = 3;
const STEP_MS = 180;

const amount = document.getElementById("amount")!;
const blocks = document.getElementById("blocks")!;
const calm = window.matchMedia("(prefers-reduced-motion: reduce)");

let shown = 0; // reserves on screen
let wanted = 0;
let moving = false;

const addSlot = () => blocks.append(document.createElement("span"));
for (let i = 0; i < PER_ACCOUNT; i++) addSlot();

/** Moves the number and the blocks one reserve at a time, so the eye can follow the change. */
export async function showLocked(xlm: number): Promise<void> {
  wanted = Math.round(xlm / RESERVE);
  if (moving) return;
  moving = true;
  while (shown !== wanted) {
    if (wanted > shown) fill(shown++);
    else empty(--shown);
    amount.textContent = shown === 0 ? "0" : (shown * RESERVE).toFixed(1);
    if (!calm.matches) await new Promise((done) => setTimeout(done, STEP_MS));
  }
  moving = false;
}

function fill(index: number): void {
  while (blocks.children.length <= index) addSlot();
  blocks.children[index]!.replaceChildren(document.createElement("i"));
}

function empty(index: number): void {
  const slot = blocks.children[index]!;
  const leave = () => {
    slot.replaceChildren();
    if (blocks.children.length > PER_ACCOUNT && index >= wanted) slot.remove();
  };
  const block = slot.firstElementChild;
  if (calm.matches || !block) return leave();
  block.classList.add("leaving");
  block.addEventListener("animationend", leave, { once: true });
}
