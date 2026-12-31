# Reserve Return

**Wallet apps get back the XLM they lock for new users who never show up. The Stellar network itself refuses if the account holds more than 0.01 XLM or 0.01 of a dollar token, or sent a transaction recently.**

**[Open the live demo](https://yusufislamerdogan18-sudo.github.io/reserve-return/)** (testnet, no wallet needed) · [Watch the 2-minute video](https://youtu.be/WPr9Y2Wonh8)

## How to run

The demo runs on testnet. It needs Node 22.12 or newer, but no keys, no wallet and no money:

```
npm ci
npm run demo
```

In about two minutes it opens six accounts, tries to close all of them and prints the network's answers. `npm run web` is the same demo in your browser.

![The browser demo after a user never came back: the network closed the account and the app has 0 XLM locked](docs/demo.jpg)

## The problem

Every Stellar account needs a small deposit in XLM, the reserve. A wallet app can pay it for a new user: 1.5 XLM for an account that can hold one token such as USDC. If the user never comes back, that XLM stays locked. The app has no key that can close the account, and Stellar's own way to stop paying fails on an empty account with `op_low_reserve` ([why.test.ts](test/network/why.test.ts)).

**How much is locked:** we estimate 1.1 million accounts and 1.7 million XLM on mainnet. These are accounts that an app paid for, that hold at most crumbs, that nobody has used for 90 days, and that no other key can close. About nine in ten of them were opened by one app. It is not only an old problem: about 220,000 of them were opened in the last 12 months, eight in ten by that same app. You can check this: `npm run report` takes a random sample of 2,000 accounts, read-only ([how we counted](docs/numbers.md)).

## What it does

The user signs a closing transaction on day one, together with the account opening. After 90 idle days the app can submit it and get its reserve back. At that moment the network checks the account:

| The account... | The network answers |
|---|---|
| is empty and idle | closed, reserve returned |
| only has crumbs or spam left (up to 0.01 XLM and 0.01 of a dollar token) | closed, reserve returned |
| holds more of a token | refused |
| holds more XLM | refused |
| sent a transaction of its own in the last 90 days | refused |
| is fine, but the app changed the transaction | refused |

There are things the network does not see here. They are listed under [Limits](#limits).

**On the ledger.** Real answers from `npm run demo` on testnet, 26 December 2026. The demo waits 20 seconds instead of 90 days; the rule is the same:

| Case | Transaction |
|---|---|
| never used | [closed](https://stellar.expert/explorer/testnet/tx/dae14453e1c73c296d4a9167f6d82f156a03072f2502f5e11062c3d81b6d7d18) |
| got XLM and token spam | [closed](https://stellar.expert/explorer/testnet/tx/5c82cdb7df8af36d707aa8bfd8b1b9529f38764f472238b84ec54214bdee054e) |
| holds 5 test dollars | [refused](https://stellar.expert/explorer/testnet/tx/dc23ed4f2232287326f7f2e1ffbc7929d1215dec6e79786424ba1f5268b85104) |
| holds 1 XLM | [refused](https://stellar.expert/explorer/testnet/tx/042d57239256f2d2465c18aafce6370014a1a11f9750944488353f684943006c) |
| holds 1 XLM, plain closing **without our check** | [closed, and the app got the user's 1 XLM](https://stellar.expert/explorer/testnet/tx/4908112c673bd3208c58bc8249a05f40837a5453c57624af4a9c287d210a2277) |

In the other cases the network turns the transaction away without recording it, so there is no link. Testnet is reset from time to time; run the demo for fresh links.

## What is new

- **The network checks the XLM balance, not our code.** Stellar has no built-in "only if the account holds less than X". We found a way to ask for it: the closing makes an offer to buy so much XLM that the account only has room for it when it is almost empty. If it is not, the whole closing fails. There is no contract. Without this check, a closing signed in advance takes whatever XLM the user has by then ([guard.test.ts](test/network/guard.test.ts)).
- **One signing lasts.** The user signs once, before the app pays. Normal use does not cancel the closing; it only starts the 90 days again.
- **Closing is not the end.** Since Protocol 26 in 2026 ([CAP-73](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0073.md)), the same address can open again when a contract pays at least 1 XLM to it. We tried it: the same key works, the old closings do not, and money that was waiting for the user to claim it is still there ([return.test.ts](test/network/return.test.ts)). Ordinary payments fail until the account is open again, as they do for any address without one.

## Who it is for

Wallet apps whose users hold their own keys and need a working address from the start. If your wallet can wait for the first payment before it opens the account, do that instead: it costs nothing for people who never show up. Wallets built on contract accounts pay no such reserve and do not need this. Reserve Return also covers accounts that were used and then emptied.

| | Works when | Reserve Return instead |
|---|---|---|
| Stop sponsoring (built into Stellar) | the account can pay its own reserve | closes accounts that hold nothing |
| Closing tools: [LumenWipe](https://github.com/LumenWipe/lumenwipe), [Dustin](https://github.com/mkaya13/dustin) | the owner comes back and signs | takes that signature on day one |
| [Molt](https://github.com/wildanrhmn/molt) for wallets, also made for this hackathon | the app renews the approval in every transaction the user sends, and checks the XLM itself | one signing lasts through normal use, and the network checks the XLM |
| [cavos-labs/reserve](https://github.com/cavos-labs/reserve) | the account can wait for its first payment | the address works from the start |

## Add it to your wallet

```ts
// server: prepare the opening. Nothing is paid yet
const offer = await offerOpening(horizon, address, policy);

// phone: look the address up, check the offer, then sign it together with the closings. The key never leaves the phone
const sequence = await currentSequence(horizon, address); // undefined for a new account
const reply = acceptOpening(offer, userKeys, policy, sequence);

// server: check the closings, save them, then pay
const answer = await openAccount(horizon, offer, reply, policy, { sponsor: sponsorKeys, save });

// server, once a day: close what nobody used
for await (const result of sweep(horizon, records, policy, keys)) if (result.action === "gone") await db.delete(recordId(result));
```

**Users you already have** can join too, if your app pays for their account and it has trustlines for the tokens of your policy and nothing else. The next time they open your app, the same calls add the closings ([join.test.ts](test/network/join.test.ts)).

[docs/wallet.md](docs/wallet.md) has the one-time setup, the policy both sides share, and what to tell the user. [examples/wallet-app.ts](examples/wallet-app.ts) is a small wallet app in one file; run it with `npm run example`.

## How it works

1. **Open.** The app prepares the account opening. The user's side checks it and signs it, together with three closings, each in two versions: for an empty account and for one with token crumbs. The app checks the closings, then pays for the account ([accounts.ts](src/core/accounts.ts), [opening.ts](src/core/opening.ts), [verify.ts](src/core/verify.ts)).
2. **Wait.** Every transaction from the user's account starts the 90 days again (`minSeqAge`, CAP-21).
3. **Close.** The closing ([closing.ts](src/core/closing.ts)) gives the account a throwaway token, the guard token, and offers all of it for XLM. The offer is so large that it only fits if the account holds at most 0.01 XLM ([guard.ts](src/core/guard.ts)). Then the closing removes the offer and the trustlines and merges the account into the app's. If any step fails, the account keeps everything it had.

Token crumbs need one more step. The user signs on day one, when nobody knows how much will be left, and a signed payment cannot change its amount. So the closing always sends back exactly 0.01, and the app first adds what is missing.

The user can cancel every closing with one transaction (`buildOptOut`). If the account holds no XLM, the app has to pay its fee.

## Limits

- It works for accounts whose user signed the closings: on day one, or later when they open the app again. It cannot free the XLM of users who are already gone.
- Up to 0.01 XLM and 0.01 of a dollar token go to the app when it closes an account. The user agrees to both limits by signing.
- The network does not look at tokens that live only in contracts, contract positions or claimable balances. The package has a check for contract tokens (`holdsContractToken`).
- Only a transaction whose source is the user's account counts as use. If the app sends a user's payment inside its own transaction, it must add `usedNow(user)`.
- A stranger who sends the account more than the limits keeps it open. Nobody gains the user's money that way; the XLM stays locked, as it does today.
- Sign-ups go one at a time per sponsor account, about 5 seconds each. An app with more uses several sponsor accounts.
- Built and tested on testnet. Not audited, and not used by a wallet yet.

[docs/limits.md](docs/limits.md) has the details and the tests behind them.

## All commands

| Command | What it does |
|---|---|
| `npm run web` | The same demo in your browser: open an account, pick what happens to it, try to close it |
| `npm run example` | A small wallet app, phone and server apart, that uses the package below |
| `npm test` | Unit tests, no network |
| `npm run test:network` | The rules above and their edge cases on live testnet, about two minutes |
| `npm run web:build` | Builds the browser demo as a static site in `dist/` |
| `npm run report` | Read-only estimate of the XLM locked on mainnet. Add `-- <address>` for one sponsor |
