# Reserve Return

**Wallet apps get back the XLM they lock for new users who never show up, and the Stellar network refuses if the account holds a token or more than 0.01 XLM, or was used recently.**

The Stellar network asks for a small deposit, the reserve, for every account. A wallet app can pay it for a new user (it "sponsors" the account): 1.5 XLM for an account that can hold one token such as USDC. If the user never comes back, that XLM stays locked. With Reserve Return the user signs a closing transaction on day one. After 90 idle days the app can submit it and unlock its reserve.

The network itself checks the account when the app tries to close it:

| The account... | The network answers |
|---|---|
| is empty and idle | closed, reserve returned |
| only received spam (up to 0.01 XLM) | closed, reserve returned |
| holds any amount of a token | refused |
| holds more than 0.01 XLM | refused |
| sent a transaction in the last 90 days | refused |
| is fine, but the app changed the transaction | refused |

There are things the network does not see here, such as Soroban-only tokens. They are listed under [Limits](#limits).

**On the ledger.** Real answers from `npm run demo` on testnet, 25 December 2026:

| Case | Transaction |
|---|---|
| never used | [closed](https://stellar.expert/explorer/testnet/tx/dc0c1d0cee0b26b591e6a091cf9091dd1e285d4f092677e0c1bcb98085211d02) |
| only received spam | [closed](https://stellar.expert/explorer/testnet/tx/f0be34ac17f244165c7ab2a8794b9feda517e1d527a43c78b07e987867f6c422) |
| holds 5 test dollars | [refused](https://stellar.expert/explorer/testnet/tx/6fdf16e50c2b56b93409722e95be5d27fa2f583c3cc53e9485f9ba68226f8b71) |
| holds 1 XLM | [refused](https://stellar.expert/explorer/testnet/tx/69681d43e653e9c9e87dd524c954ac21494db4693f4cc7776cefd074d16b0637) |

In the other two cases the network turns the transaction away without recording it, so there is no link. Testnet is reset from time to time; run the demo for fresh links.

## Why it is needed

Stellar already lets an app stop sponsoring an account, but only if the account can pay the reserve itself. An account that was never used cannot, so the network answers `op_low_reserve` and the XLM stays locked. [why.test.ts](test/network/why.test.ts) shows this on live testnet, and then closes the same account with Reserve Return.

Services that hold the account's key can simply merge it back. A wallet whose users hold their own keys cannot. Another Stellar team puts it this way: "An address that is created and never used is money gone for good" ([cavos-labs/reserve](https://github.com/cavos-labs/reserve)).

**How much is locked.** `npm run report -- <address>` samples a real mainnet sponsor, read-only. On 25 December 2026 we looked at 200 random accounts of each sponsor:

| Sponsor | XLM locked in total | Of the 200 accounts, empty and idle for 90 days |
|---|---|---|
| [GAUA...PNJU](https://stellar.expert/explorer/public/account/GAUA7XL5K54CC2DDGP77FJ2YBHRJLT36CPZDXWPM6MP7MANOGG77PNJU) | 2,167,473 | 71% |
| [GCZG...44JV](https://stellar.expert/explorer/public/account/GCZGSFPITKVJPJERJIVLCQK5YIHYTDXCY45ZHU3IRCUC53SXSCAL44JV) | 1,096,385 | 77% |
| [GANJ...CYUD](https://stellar.expert/explorer/public/account/GANJTB4W5FNOZYVU62OJBAUU4R2FLY7J7H23ZXDZHGKUYDM5IGJDCYUD) | 184,327 | 60% |

These are estimates, and we do not know who holds the keys of those accounts. Reserve Return cannot free this XLM; it keeps new accounts from adding to it.

**Why not open the account later?** If your wallet can wait for the first payment, do that: it costs nothing for people who never show up, and it is what cavos-labs/reserve does. Reserve Return is for wallets whose users need a working address from the start, and it also covers accounts that were used and then emptied.

## How to run

Needs Node 22.12 or newer. No keys, no wallet, no money: everything uses throwaway testnet accounts.

```
npm ci
npm run demo
```

In under two minutes it opens five accounts on testnet, tries to close all of them, and prints the network's answers, with explorer links for the closed ones. It exits with an error if an answer is not the expected one. The demo waits 20 seconds instead of 90 days.

| Command | What it does |
|---|---|
| `npm run web` | The same demo in your browser: open an account, pick what happens to it, try to close it |
| `npm test` | Unit tests, no network |
| `npm run test:network` | The rules above and their edge cases on live testnet, about two minutes |
| `npm run web:build` | Builds the browser demo as a static site in `dist/` |
| `npm run report -- <address>` | Read-only estimate for a real mainnet sponsor |

## How it works

1. **Open.** The user's side checks the opening the app prepared, then signs it together with three closings. The app checks the closings, then opens the account and pays the reserves ([opening.ts](src/core/opening.ts), [verify.ts](src/core/verify.ts)).
2. **Wait.** Normal use keeps the closing valid but restarts the 90 days (`minSeqAge`, CAP-21).
3. **Close.** The closing ([closing.ts](src/core/closing.ts)) places an offer that only fits an account with almost no XLM ([guard.ts](src/core/guard.ts)), removes it, removes the app's trustlines and merges the account. If any step fails, the account keeps everything it had.

There is no contract. The app stores three signed transactions per user and runs a regular sweep (`sweepOne`). The user keeps the only key and can cancel every closing with one transaction (`buildOptOut`); while the account holds no XLM, someone else has to pay that fee.

## Limits

- It works for accounts opened with it. It cannot free XLM that is already locked.
- The network does not look at Soroban-only tokens, contract positions or claimable balances in this transaction. An app that uses those must check them itself before closing.
- Closing an account has to send its last XLM somewhere: up to 0.01 XLM goes to the sponsor.
- A closing that the network refuses because of a balance is used up, costs the app a fee and restarts the 90 days. The user signs three, and `sweepOne` checks the account first so that this stays rare.
- If the user removes the app's trustline, or anyone sends the account more than 0.01 XLM, it stays open. That is cheap to do to one account on purpose. It cannot be done to all of them at once: nobody else can hold the guard token ([outsider.test.ts](test/network/outsider.test.ts)).
- Receiving money does not restart the 90 days, but holding it blocks the closing.
- The network would also close an empty account to which the user added a second signer. `sweepOne` skips such accounts to be safe.
- Built and tested on testnet. Not audited, and not used by a wallet yet.
