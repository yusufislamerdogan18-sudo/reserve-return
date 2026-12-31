import { Account, Asset, type FeeBumpTransaction, type Horizon, Keypair, Networks, NotFoundError, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  classify, ledgerAYearAgo, DAY, accountStatus, type AccountView, buildClosing, type ClosingRecord, buildOptOut, explain, amountToStroops, DEFAULT_DUST, guardAmount, INT64_MAX,
  nextClosing, planOpenedAt, buildJoin, buildOpening, type Policy, prepareSubmission, SEQUENCE_GAP, signClosings, stroopsToAmount, verifyClosing, verifyOpening, crumbTopUps, problemWith,
  acceptOpening, GUARD_OFFER, openAccount, openingLanded, recordId, sponsorProblem, noOtherKeyCanClose, type OpeningOffer, type OpeningReply, sweep,
} from "../src/core/index.ts";

const user = Keypair.random(), sponsor = Keypair.random(), guardIssuer = Keypair.random();
const usd = new Asset("USD", Keypair.random().publicKey());
const policy: Policy = {
  networkPassphrase: Networks.TESTNET, sponsor: sponsor.publicKey(), guardIssuer: guardIssuer.publicKey(),
  tokens: [{ asset: usd, dust: DEFAULT_DUST }], idleSeconds: 90 * 86400, dustStroops: DEFAULT_DUST,
};
const openedAt = 5n << 32n;

describe("guard", () => {
  it("leaves room for exactly the dust limit", () => {
    expect(INT64_MAX - amountToStroops(guardAmount(DEFAULT_DUST))).toBe(DEFAULT_DUST);
  });
  it("refuses a dust limit that is real money or negative", () => {
    expect(() => guardAmount(10_000_000n)).toThrow();
    expect(() => guardAmount(-1n)).toThrow();
  });
  it("formats stroops", () => {
    expect(stroopsToAmount(1n)).toBe("0.0000001");
    expect(stroopsToAmount(12_345_678n)).toBe("1.2345678");
  });
});

describe("opening", () => {
  it("plans a sequence number new accounts have not reached yet", () => {
    expect(planOpenedAt(100)).toBeGreaterThan(100n << 32n);
  });
  it("gives the user no XLM and starts the idle clock with the planned number", () => {
    const tx = buildOpening(new Account(policy.sponsor, "1"), user.publicKey(), openedAt, policy);
    expect(tx.operations[1]).toMatchObject({ type: "createAccount", startingBalance: "0.0000000" });
    expect(tx.operations.at(-1)).toMatchObject({ type: "bumpSequence", bumpTo: openedAt.toString(), source: user.publicKey() });
  });
});

describe("opening, as the user checks it", () => {
  const sponsorAccount = () => new Account(policy.sponsor, "1");
  const agreed = () => buildOpening(sponsorAccount(), user.publicKey(), openedAt, policy);
  it("accepts the agreed opening", () => {
    expect(verifyOpening(agreed(), user.publicKey(), openedAt, policy)).toBe(true);
  });
  it("refuses an opening that also makes the app a signer", () => {
    const tampered = TransactionBuilder.cloneFrom(agreed())
      .addOperation(Operation.setOptions({ source: user.publicKey(), signer: { ed25519PublicKey: policy.sponsor, weight: 1 } })).build();
    expect(verifyOpening(tampered, user.publicKey(), openedAt, policy)).toBe(false);
  });
  it("refuses another plan, user or payer", () => {
    expect(verifyOpening(agreed(), user.publicKey(), openedAt + 1n, policy)).toBe(false);
    expect(verifyOpening(agreed(), guardIssuer.publicKey(), openedAt, policy)).toBe(false);
    expect(verifyOpening(agreed(), user.publicKey(), openedAt, { ...policy, sponsor: guardIssuer.publicKey() })).toBe(false);
  });
  it("refuses a missing ledger limit, another fee, and a number that leaves no room for transactions", () => {
    const rebuilt = (options: object) => verifyOpening(
      TransactionBuilder.cloneFrom(agreed(), options).build(), user.publicKey(), openedAt, policy);
    expect(rebuilt({})).toBe(true);
    expect(rebuilt({ ledgerbounds: { minLedger: 0, maxLedger: 0 } })).toBe(false);
    expect(rebuilt({ fee: "20000" })).toBe(false);
    for (const at of [0n, openedAt + 1n, INT64_MAX - 3_000_000n]) {
      expect(verifyOpening(buildOpening(sponsorAccount(), user.publicKey(), at, policy), user.publicKey(), at, policy)).toBe(false);
    }
  });
  it("accepts bringing in an existing account only from its real sequence number, and only upwards", () => {
    const join = (sequence: string, at = openedAt, seen: string | undefined = sequence) =>
      verifyOpening(buildJoin(new Account(user.publicKey(), sequence), at, policy), user.publicKey(), at, policy, seen);
    expect(join("77")).toBe(true);
    expect(join("77", openedAt, "78")).toBe(false); // the app lies about where the account stands
    expect(join(openedAt.toString())).toBe(false); // the closings would be valid at once
    const tx = buildJoin(new Account(user.publicKey(), "77"), openedAt, policy);
    expect(verifyOpening(tx, user.publicKey(), openedAt, policy)).toBe(false); // the user thinks the address is new
    expect(verifyOpening(tx, sponsor.publicKey(), openedAt, policy, "77")).toBe(false);
    const extra = TransactionBuilder.cloneFrom(tx).addOperation(Operation.setOptions({ masterWeight: 0 })).build();
    expect(verifyOpening(extra, user.publicKey(), openedAt, policy, "77")).toBe(false);
    expect(verifyOpening(agreed(), user.publicKey(), openedAt, policy, "77")).toBe(false);
  });
  it("cannot land after the ledger its closings were planned for", () => {
    const tx = buildOpening(sponsorAccount(), user.publicKey(), planOpenedAt(100), policy);
    expect(BigInt(tx.ledgerBounds!.maxLedger) << 32n).toBe(planOpenedAt(100));
  });
});

describe("closing", () => {
  it("survives user activity: valid from the opening sequence up to its own", () => {
    const tx = buildClosing(user.publicKey(), openedAt, 2, policy);
    expect(tx.minAccountSequence).toBe(openedAt.toString());
    expect(BigInt(tx.sequence)).toBe(openedAt + 2n * SEQUENCE_GAP);
    expect(tx.minAccountSequenceAge?.toString()).toBe(String(90 * 86400));
  });
  it("ends by merging into the sponsor", () => {
    const last = buildClosing(user.publicKey(), openedAt, 1, policy).operations.at(-1);
    expect(last).toMatchObject({ type: "accountMerge", destination: policy.sponsor });
  });
  it("moves to the next signature once one is used up", () => {
    const record = signClosings(user, openedAt, policy);
    expect(nextClosing(record, openedAt, policy)?.sequence).toBe((openedAt + SEQUENCE_GAP).toString());
    expect(nextClosing(record, openedAt + SEQUENCE_GAP, policy)?.sequence).toBe((openedAt + 2n * SEQUENCE_GAP).toString());
    expect(nextClosing(record, openedAt + 3n * SEQUENCE_GAP, policy)).toBeUndefined();
  });
  it("is paid by the sponsor, not the user", () => {
    const closing = nextClosing(signClosings(user, openedAt, policy), openedAt, policy)!;
    const outer = prepareSubmission(closing, sponsor, guardIssuer, policy.networkPassphrase);
    expect(outer.feeSource).toBe(policy.sponsor);
    expect(outer.innerTransaction.fee).toBe("0");
    expect(outer.innerTransaction.signatures).toHaveLength(3);
  });
  it("opt-out moves the sequence past every signed closing", () => {
    const record = signClosings(user, openedAt, policy);
    const op = buildOptOut(new Account(user.publicKey(), openedAt.toString()), record, policy).operations[0] as Operation.BumpSequence;
    expect(nextClosing(record, BigInt(op.bumpTo), policy)).toBeUndefined();
  });
  it("signs a second kind for token crumbs that uses the same sequence numbers", () => {
    const record = signClosings(user, openedAt, policy);
    const plain = nextClosing(record, openedAt, policy)!, crumbs = nextClosing(record, openedAt, policy, true)!;
    expect(crumbs.sequence).toBe(plain.sequence);
    const payments = (tx: Transaction) => tx.operations.filter((op) => op.type === "payment" && op.asset.getCode() === "USD");
    expect(payments(plain)).toHaveLength(0);
    expect(payments(crumbs)).toMatchObject([{ destination: policy.sponsor, amount: "0.0100000" }]);
  });
  it("rejects closing number 0", () => expect(() => buildClosing(user.publicKey(), openedAt, 0, policy)).toThrow());
});

describe("verifyClosing", () => {
  const check = (tx: Transaction, signer = user) => {
    tx.sign(signer);
    return verifyClosing(tx.toXDR(), user.publicKey(), openedAt, policy);
  };
  it("accepts what the policy promises", () => {
    expect(check(buildClosing(user.publicKey(), openedAt, 3, policy))).toEqual({ ok: true, closing: 3, crumbs: false });
    expect(check(buildClosing(user.publicKey(), openedAt, 3, policy, true))).toEqual({ ok: true, closing: 3, crumbs: true });
  });
  it.each<[string, Policy]>([
    ["another destination", { ...policy, sponsor: Keypair.random().publicKey() }],
    ["a shorter idle time", { ...policy, idleSeconds: 60 }],
    ["a higher dust limit", { ...policy, dustStroops: 9_000_000n }],
    ["another token list", { ...policy, tokens: [] }],
    ["a higher token limit", { ...policy, tokens: [{ asset: usd, dust: 50_000_000n }] }],
  ])("refuses %s", (_, other) => {
    expect(check(buildClosing(user.publicKey(), openedAt, 1, other, true))).toMatchObject({ ok: false, reason: expect.stringContaining("other than the agreed") });
  });
  it("refuses a closing somebody else signed", () => {
    expect(check(buildClosing(user.publicKey(), openedAt, 1, policy), sponsor)).toMatchObject({ ok: false, reason: expect.stringContaining("did not sign") });
  });
  it("refuses signatures the network would trip over", () => {
    const closing = () => buildClosing(user.publicKey(), openedAt, 1, policy);
    const extra = closing();
    extra.sign(Keypair.random());
    expect(check(extra).ok).toBe(false);
    const wrongHint = closing();
    wrongHint.sign(user);
    wrongHint.signatures[0]!.hint.value[0]! ^= 1;
    expect(verifyClosing(wrongHint.toXDR(), user.publicKey(), openedAt, policy).ok).toBe(false);
    expect(verifyClosing(closing().toXDR(), user.publicKey(), openedAt, policy).ok).toBe(false); // none at all
  });
  it("finds what is wrong with a whole record before the app pays", () => {
    const record = signClosings(user, openedAt, policy);
    expect(problemWith(record, policy)).toBeUndefined();
    expect(problemWith({ ...record, crumbClosings: [] }, policy)).toContain("missing");
    expect(problemWith({ ...record, closings: record.closings.slice(1), crumbClosings: record.crumbClosings.slice(1) }, policy)).toContain("missing");
    expect(problemWith({ ...record, closings: [...record.closings, ...record.closings] }, policy)).toContain("expected 3");
    expect(problemWith({ ...record, closings: [...record.closings].reverse() }, policy)).toContain("order");
    expect(problemWith({ ...record, crumbClosings: record.closings }, policy)).toContain("order");
    const strict = { ...policy, tokens: [{ asset: usd, dust: 0n }] };
    expect(problemWith(signClosings(user, openedAt, strict), strict)).toBeUndefined();
  });
  it("refuses an extra operation", () => {
    const tx = new TransactionBuilder(new Account(user.publicKey(), (openedAt + SEQUENCE_GAP - 1n).toString()), {
      fee: "0", networkPassphrase: policy.networkPassphrase,
    }).addOperation(Operation.payment({ destination: policy.sponsor, asset: usd, amount: "5" })).setTimeout(0).build();
    expect(check(tx).ok).toBe(false);
  });
  it("refuses another account and unreadable input", () => {
    expect(check(buildClosing(Keypair.random().publicKey(), openedAt, 1, policy)).ok).toBe(false);
    expect(verifyClosing("nope", user.publicKey(), openedAt, policy).ok).toBe(false);
  });
});

describe("accountStatus", () => {
  const rules = { ...policy, idleSeconds: 60 };
  const balance = (code: string | undefined, amount: string, issuer = usd.getIssuer()) => code
    ? { asset_type: "credit_alphanum4", asset_code: code, asset_issuer: issuer, balance: amount } : { asset_type: "native", balance: amount };
  const view = (over: Partial<AccountView> = {}): AccountView => ({
    sequence: "1", sequence_time: "1000", subentry_count: 1, balances: [balance("USD", "0.0000000"), balance(undefined, "0.0000000")], ...over,
  });
  it("is ready exactly when the idle time has passed", () => {
    expect(accountStatus(view(), rules, 1059)).toEqual({ state: "waiting", secondsLeft: 1 });
    expect(accountStatus(view(), rules, 1060)).toEqual({ state: "ready", crumbs: false });
  });
  it("allows XLM and the app's own tokens up to their dust limits", () => {
    const holding = (...held: ReturnType<typeof balance>[]) => accountStatus(view({ balances: held }), rules, 9999);
    expect(holding(balance("USD", "0.0000000"), balance(undefined, "0.0100000"))).toEqual({ state: "ready", crumbs: false });
    expect(holding(balance("USD", "0.0000000"), balance(undefined, "0.0100001")).state).toBe("in-use");
    expect(holding(balance("USD", "0.0100000"))).toEqual({ state: "ready", crumbs: true });
    expect(holding(balance("USD", "0.0100001")).state).toBe("in-use");
    expect(holding(balance("USD", "0.0000001", policy.sponsor)).state).toBe("in-use"); // same code, another issuer
  });
  it("sees that an immutable account can never be closed", () => {
    expect(accountStatus(view({ flags: { auth_immutable: true } }), rules, 9999)).toMatchObject({ state: "in-use", reason: expect.stringContaining("immutable") });
  });
  it("leaves an account alone that its user's key can no longer close", () => {
    const keys = (weight: number, high_threshold: number) => accountStatus(
      view({ id: "G", signers: [{ key: "G", weight }], thresholds: { high_threshold } }), rules, 9999).state;
    expect(keys(1, 0)).toBe("ready");
    expect(keys(0, 0)).toBe("in-use");
    expect(keys(1, 2)).toBe("in-use");
  });
  it("looks at the app's own account before it spends a signature", () => {
    const line = { ...balance("USD", "1.0000000"), limit: "100.0000000" };
    const app = (xlm: string, ...lines: AccountView["balances"]) => view({ subentry_count: 1, num_sponsoring: 3, balances: [balance(undefined, xlm), ...lines] });
    const crumbs = view({ balances: [balance("USD", "0.0000001")] }), full = view({ balances: [balance("USD", "0.0100000")] });
    // 2 + 1 + 3 entries lock 3 XLM; a closing needs 1.05 more for a moment
    expect(sponsorProblem(app("4.0500000"), policy)).toBeUndefined();
    expect(sponsorProblem(app("4.0499999"), policy)).toContain("spare XLM");
    expect(sponsorProblem(app("9.0000000"), policy, view())).toBeUndefined(); // no crumbs, no token needed
    expect(sponsorProblem(app("9.0000000", line), policy, crumbs)).toBeUndefined();
    expect(sponsorProblem(app("9.0000000"), policy, crumbs)).toContain("no USD trustline");
    expect(sponsorProblem(app("9.0000000", { ...line, balance: "0.0099998" }), policy, crumbs)).toContain("needs a little USD");
    expect(sponsorProblem(app("9.0000000", { ...line, balance: "100.0000000" }), policy, full)).toContain("trustline is full");
  });
  it("does not spend a signature on crumbs a trustline cannot send back", () => {
    const line = (amount: string, over: object) => accountStatus(view({ balances: [{ ...balance("USD", amount), ...over }] }), rules, 9999);
    expect(line("0.0000001", { is_authorized: true, limit: "0.0100000" }).state).toBe("ready");
    expect(line("0.0000001", { is_authorized: false })).toMatchObject({ state: "in-use", reason: expect.stringContaining("frozen") });
    expect(line("0.0000001", { limit: "0.0050000" }).state).toBe("in-use");
    expect(line("0.0000000", { is_authorized: false }).state).toBe("ready"); // an empty trustline can go
    const app = view({ balances: [balance(undefined, "9.0000000"), { ...balance("USD", "1.0000000"), limit: "100.0000000", is_authorized: false }] });
    expect(sponsorProblem(app, policy, view({ balances: [balance("USD", "0.0000001")] }))).toContain("frozen");
  });
  it("tops crumbs up to exactly the limit", () => {
    const left = (amount: string) => crumbTopUps(view({ balances: [balance("USD", amount)] }), rules).map((t) => t.stroops);
    expect(left("0.0000001")).toEqual([99_999n]);
    expect(left("0.0100000")).toEqual([]);
  });
  it("counts an unexpected or missing entry as in use", () => {
    expect(accountStatus(view({ subentry_count: 2 }), rules, 9999).state).toBe("in-use");
    expect(accountStatus(view({ subentry_count: 0 }), rules, 9999).state).toBe("in-use");
    const other = view({ balances: [balance("EUR", "0.0000000"), balance(undefined, "0.0000000")] }); // one trustline, not ours
    expect(accountStatus(other, rules, 9999).state).toBe("in-use");
  });
});

describe("explain", () => {
  it.each([
    [{ operations: ["op_success", "op_line_full"] }, "holds XLM"],
    [{ operations: ["op_invalid_limit", "op_has_sub_entries"] }, "token balance, or its trustline is gone"],
    [{ inner_transaction: "tx_bad_minseq_age_or_gap" }, "idle long enough"],
    [{ transaction: "tx_something_new" }, "tx_something_new"],
    [{ operations: ["op_low_reserve"] }, "app's account is short of XLM"],
    [{ operations: ["op_immutable_set"] }, "immutable"],
    [{ operations: [...Array(12).fill("op_success"), "op_line_full"] }, "app's own trustline is full"],
    [{ transaction: "tx_failed", operations: ["op_line_full"] }, "receiving trustline is full"], // a top-up, not a closing
    [{ transaction: "tx_bad_seq" }, "faster"],
    [{ inner_transaction: "tx_bad_seq", transaction: "tx_fee_bump_inner_failed" }, "already used or cancelled"],
    [{ transaction: "tx_too_late" }, "too late"],
  ])("%j", (codes, text) => expect(explain(codes)).toContain(text));
  it("knows where the guard offer is", () => {
    expect(buildClosing(user.publicKey(), openedAt, 1, policy).operations[GUARD_OFFER]!.type).toBe("manageSellOffer");
  });

  const seen = (...balances: AccountView["balances"]) => ({ sequence: "1", subentry_count: 1, balances });
  it("names the token when the account was read before the refusal", () => {
    const codes = { operations: ["op_invalid_limit", "op_has_sub_entries"] };
    expect(explain(codes, seen({ asset_type: "credit_alphanum12", asset_code: "TESTUSD", balance: "5.0000000" })))
      .toBe("The account holds 5 TESTUSD");
    expect(explain(codes, seen({ asset_type: "native", balance: "0.0000000" })))
      .toBe("The app's trustline is gone from the account");
  });
  it("names the XLM amount", () => {
    expect(explain({ operations: ["op_line_full"] }, seen({ asset_type: "native", balance: "1.5000000" })))
      .toBe("The account holds 1.5 XLM, more than the limit");
  });
});

describe("report", () => {
  const now = 1_000 * DAY;
  const payer = policy.sponsor;
  const base = { sequence: "1", id: "G", subentry_count: 0, signers: [{ key: "G", weight: 1 }], thresholds: { high_threshold: 0 }, balances: [{ asset_type: "native", balance: "0.0000000" }] };
  it("uses the same limits as a closing", () => {
    const kind = (asset_type: string, balance: string) => classify({ ...base, balances: [{ asset_type, balance }] }, payer, now);
    expect(kind("native", "0.0000001")).toBe("empty and idle");
    expect(kind("native", "0.0100001")).toBe("in use");
    expect(kind("credit_alphanum4", "0.0100001")).toBe("in use");
  });
  it("trusts the user's own last transaction over later changes by others", () => {
    const changed = new Date((now - DAY) * 1000).toISOString();
    expect(classify({ ...base, sequence_time: String(now - 91 * DAY), last_modified_time: changed }, payer, now)).toBe("empty and idle");
    expect(classify({ ...base, last_modified_time: changed }, payer, now)).toBe("empty, recently active");
  });
  it("knows whether other keys are enough to close an account", () => {
    const withOther = (own: number, other: number, high_threshold: number) =>
      noOtherKeyCanClose({ ...base, signers: [{ key: "G", weight: own }, { key: "S", weight: other }], thresholds: { high_threshold } });
    expect(noOtherKeyCanClose(base)).toBe(true);
    expect(withOther(1, 1, 0)).toBe(false);
    expect(withOther(0, 1, 1)).toBe(false);
    expect(withOther(2, 1, 2)).toBe(true);
  });
  it("does not count accounts with entries the sponsor does not pay for", () => {
    const line = (sponsor?: string) => ({ asset_type: "credit_alphanum4", balance: "0.0000000", sponsor });
    const kind = (subentry_count: number, ...lines: ReturnType<typeof line>[]) =>
      classify({ ...base, subentry_count, balances: [...base.balances, ...lines] }, payer, now);
    expect(kind(1, line(payer))).toBe("empty and idle");
    expect(kind(1, { ...line(payer), balance: "0.0075668" })).toBe("idle, token crumbs only");
    expect(kind(1, line())).toBe("in use");
    expect(kind(2, line(payer))).toBe("in use"); // an offer or data entry
  });
});

describe("opening between two parties", () => {
  const account = new Account(policy.sponsor, "7");
  const offer = { opening: buildOpening(account, user.publicKey(), openedAt, policy).toXDR(), openedAt: openedAt.toString() };
  const another = { ...offer, opening: buildOpening(account, guardIssuer.publicKey(), openedAt, policy).toXDR() };
  const server = {
    sent: [] as Transaction[],
    taken: false,
    async submitTransaction(tx: Transaction) { this.sent.push(tx); },
    async loadAccount() { if (this.taken) return {}; throw new NotFoundError("no account", {} as never); },
  };
  const saved: unknown[] = [];
  const open = (...[o, reply]: [OpeningOffer, OpeningReply]) => {
    server.sent = [];
    saved.length = 0;
    return openAccount(server as unknown as Horizon.Server, o, reply, policy, { sponsor, save: (record) => saved.push(record) });
  };
  it("ends with both signatures on the opening the app made", async () => {
    expect(await open(offer, JSON.parse(JSON.stringify(acceptOpening(offer, user, policy, undefined))))).toMatchObject({ accepted: true });
    expect(saved).toHaveLength(1);
    const [sent] = server.sent;
    expect(sent!.signatures).toHaveLength(2);
    for (const key of [user, sponsor]) expect(sent!.signatures.some((s) => key.verify(sent!.hash(), s.signature))).toBe(true);
  });
  it("the user does not sign an opening that does more than agreed", () => {
    const builder = TransactionBuilder.cloneFrom(buildOpening(account, user.publicKey(), openedAt, policy));
    const extra = builder.addOperation(Operation.setOptions({ source: user.publicKey(), masterWeight: 0 })).build();
    expect(() => acceptOpening({ ...offer, opening: extra.toXDR() }, user, policy, undefined)).toThrow("not what was agreed");
  });
  it("the user does not sign an opening for a new account when the account exists", () => {
    expect(() => acceptOpening(offer, user, policy, "77")).toThrow("not what was agreed");
    // @ts-expect-error a phone app in plain JavaScript that forgets the sequence
    expect(() => acceptOpening(offer, user, policy)).toThrow("Pass what currentSequence returned");
  });
  it.each<[string, (reply: OpeningReply) => OpeningReply, string]>([
    ["closings are missing", (r) => ({ ...r, record: { ...r.record, closings: [], crumbClosings: [] } }), "missing"],
    ["the closings are for another opening", (r) => ({ ...r, record: { ...r.record, openedAt: "5" } }), "another opening"],
    ["the closings are for another account", (r) => ({ ...r, record: { ...r.record, account: sponsor.publicKey() } }), "another account"],
    ["somebody else signed", (r) => ({ ...r, signature: acceptOpening(another, guardIssuer, policy, undefined).signature }), "nvalid signature"],
  ])("the app does not pay if %s", async (_, change, reason) => {
    await expect(open(offer, change(acceptOpening(offer, user, policy, undefined)))).rejects.toThrow(reason);
    expect([...server.sent, ...saved]).toHaveLength(0);
  });
  it("brings in an existing account with the user's signature alone, and the app pays the fee", async () => {
    const joining = { ...offer, opening: buildJoin(new Account(user.publicKey(), "77"), openedAt, policy).toXDR() };
    server.taken = true;
    expect(await open(joining, acceptOpening(joining, user, policy, "77"))).toMatchObject({ accepted: true });
    server.taken = false;
    const sent = server.sent[0] as unknown as FeeBumpTransaction;
    expect(sent.feeSource).toBe(policy.sponsor);
    expect(sent.innerTransaction.signatures).toHaveLength(1);
    expect(saved).toHaveLength(1);
  });
  it("keeps the first record when the address already has an account", async () => {
    server.taken = true;
    await expect(open(offer, acceptOpening(offer, user, policy, undefined))).rejects.toThrow("already has an account");
    expect([...server.sent, ...saved]).toHaveLength(0);
    server.taken = false;
  });
});

it("finds the ledger that closed a year ago, although ledgers got faster", async () => {
  // 6 seconds per ledger until ledger 60 million, 5 seconds after it
  const closedAt = (ledger: number) => new Date(1000 * (ledger < 6e7 ? ledger * 6 : 6e7 * 6 + (ledger - 6e7) * 5)).toISOString();
  const answer = (sequence: number) => ({ sequence, closed_at: closedAt(sequence) });
  const ledgers = () => ({
    order: () => ({ limit: () => ({ call: async () => ({ records: [answer(64_000_000)] }) }) }),
    ledger: (sequence: number) => ({ call: async () => answer(sequence) }),
  });
  const ledger = await ledgerAYearAgo({ ledgers } as unknown as Horizon.Server);
  const days = (Date.parse(closedAt(64_000_000)) - Date.parse(closedAt(ledger))) / 86_400_000;
  expect(Math.abs(days - 365)).toBeLessThan(0.05);
});

describe("sweep", () => {
  const at = (ledger: number) => (BigInt(ledger) << 32n).toString();
  /** A server at ledger 7 that knows only these accounts. */
  const network = (accounts: Record<string, string | Error>) => ({
    ledgers: () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [{ sequence: 7 }] }) }) }) }),
    loadAccount: async (address: string) => {
      const sequence = accounts[address];
      if (sequence instanceof Error) throw sequence;
      if (!sequence) throw new NotFoundError("gone", {} as never);
      return { sequence, subentry_count: 1, balances: [{ asset_type: "native", balance: "5.0000000" }] };
    },
  }) as unknown as Horizon.Server;
  const run = async (server: Horizon.Server, records: ClosingRecord[]) => {
    const results = [];
    for await (const result of sweep(server, records, policy, { sponsor, guardIssuer })) results.push(result);
    return results;
  };
  const record = (account: string, ledger: number): ClosingRecord => ({ account, openedAt: at(ledger), closings: [], crumbClosings: [] });

  it("goes on after an account it could not read, and waits for one that may still open", async () => {
    const results = await run(network({ a: new Error("outage") }), [record("a", 6), record("b", 6), record("c", 8)]);
    expect(results.map(({ account, action }) => [account, action])).toEqual([["a", "failed"], ["b", "gone"], ["c", "skipped"]]);
  });
  it("tells an old record from the new one after a user came back", async () => {
    const address = user.publicKey(), before = signClosings(user, 3n << 32n, policy), now = signClosings(user, 6n << 32n, policy);
    const db = new Map([before, now].map((r) => [recordId(r), r]));
    expect(db.size).toBe(2);
    const results = await run(network({ [address]: now.openedAt }), [...db.values()]);
    expect(results.map(({ action }) => action)).toEqual(["gone", "skipped"]);
    db.delete(recordId(results[0]!));
    expect([...db.values()]).toEqual([now]);
  });
  it("is not fooled by an account that somebody else opened at the same address", async () => {
    const server = network({ a: at(5) });
    expect(await run(server, [record("a", 6)])).toMatchObject([{ action: "gone", openedAt: at(6) }]);
    expect(await openingLanded(server, record("a", 6))).toBe(false);
    expect(await openingLanded(server, record("a", 5))).toBe(true);
  });
});
