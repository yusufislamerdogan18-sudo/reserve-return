# Reserve Return

**Wallet apps get back the XLM they lock for new users who never show up, and the Stellar network refuses if the account holds a balance or was used recently.**

When a wallet opens a Stellar account for a new user, it locks about 1.5 XLM as that user's reserve. If the user never comes back, the XLM stays locked. With Reserve Return the user signs a closing transaction on day one. After 90 idle days the app can submit it and unlock its reserve.

The network itself checks the account when the app tries to close it:

| The account... | The network answers |
|---|---|
| is empty and idle | closed, reserve returned |
| only received spam (up to 0.01 XLM) | closed, reserve returned |
| holds any amount of a token | refused |
| holds more than 0.01 XLM | refused |
| sent a transaction recently | refused |
| is fine, but the app changed the transaction | refused |

There are things the network does not see here, such as Soroban-only tokens. They are listed under [Limits](#limits).

## Why it is needed

Stellar already lets an app stop sponsoring an account, but only if the account can pay the reserve itself. An account that was never used cannot, so the network answers `op_low_reserve` and the XLM stays locked. [why.test.ts](test/network/why.test.ts) shows this on live testnet, and then closes the same account with Reserve Return.

Services that hold the account's key can simply merge it back. A wallet whose users hold their own keys cannot. Another Stellar team puts it this way: "An address that is created and never used is money gone for good" ([cavos-labs/reserve](https://github.com/cavos-labs/reserve)).

## How to run

Needs Node 22.12 or newer. No keys, no wallet, no money: everything uses throwaway testnet accounts.

```
npm ci
npm run demo
```

In under two minutes it opens five accounts on testnet, tries to close all of them, and prints the network's answers, with explorer links for the closed ones. The demo waits 20 seconds instead of 90 days.

| Command | What it does |
|---|---|
| `npm run web` | The same demo in your browser: open an account, pick what happens to it, try to close it |
| `npm test` | Unit tests, no network |
| `npm run test:network` | The rules above and their edge cases on live testnet, about two minutes |
| `npm run web:build` | Builds the browser demo as a static site in `dist/` |
| `npm run report -- <address>` | Read-only estimate for a real mainnet sponsor |

## How it works

1. **Open.** The user signs the closings first. Then the sponsor opens the account and pays the reserves ([opening.ts](src/core/opening.ts)). The user's side checks that each closing does exactly what was agreed ([verify.ts](src/core/verify.ts)).
2. **Wait.** Normal use keeps the closing valid but restarts the 90 days (`minSeqAge`, CAP-21).
3. **Close.** The closing ([closing.ts](src/core/closing.ts)) places an offer that only fits an account with almost no XLM ([guard.ts](src/core/guard.ts)), removes it, removes the app's trustlines and merges the account. If any step fails, nothing happens.

There is no contract and no server. The user keeps the only key and can cancel every closing with one transaction (`buildOptOut`).

## Limits

- It works for accounts opened with it. It cannot free XLM that is already locked.
- The network does not look at Soroban-only tokens, contract positions or claimable balances in this transaction. An app that uses those must check them itself before closing.
- Up to 0.01 XLM left in the account goes to the sponsor.
- A closing that the network refuses because of a balance is used up. The user signs three, and `sweepOne` checks the account first so that none is wasted.
- If the user removes the app's trustline, or someone sends the account more than 0.01 XLM, it stays open.
- Only transactions sent by the user's account restart the 90 days. Receiving money does not, but holding it blocks the closing.
- Built and tested on testnet. Not audited, and not used by a wallet yet.
