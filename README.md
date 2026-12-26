# Reserve Return

**Wallet apps get back the XLM they lock for new users who never show up, and the Stellar network refuses if the account holds more than 0.01 XLM or 0.01 of a dollar token, or was used recently.**

The Stellar network asks for a small deposit, the reserve, for every account. A wallet app can pay it for a new user (it "sponsors" the account): 1.5 XLM for an account that can hold one token such as USDC. If the user never comes back, that XLM stays locked. With Reserve Return the user signs a closing transaction on day one. After 90 idle days the app can submit it and unlock its reserve.

The network itself checks the account when the app tries to close it:

| The account... | The network answers |
|---|---|
| is empty and idle | closed, reserve returned |
| only has crumbs or spam left (up to 0.01 XLM and 0.01 of a dollar token) | closed, reserve returned |
| holds more of a token | refused |
| holds more XLM | refused |
| sent a transaction from its own account in the last 90 days | refused |
| is fine, but the app changed the transaction | refused |

There are things the network does not see here, such as Soroban-only tokens. They are listed under [Limits](#limits).

**On the ledger.** Real answers from `npm run demo` on testnet, 25 December 2026:

| Case | Transaction |
|---|---|
| never used | [closed](https://stellar.expert/explorer/testnet/tx/ea20bdc3682a9c08ead186b4e438858923193feffac8f181c6d5e8d053c9c277) |
| got XLM and token spam | [closed](https://stellar.expert/explorer/testnet/tx/66beaf0e7b5a03be93c45afcc7c7f5e9133474b3eab069f3b378df618c123c70) |
| holds 5 test dollars | [refused](https://stellar.expert/explorer/testnet/tx/e329c39a9866d335c8f9a9ab3b01493b9e88d0d39fe9df51938c6f6d4076bba5) |
| holds 1 XLM | [refused](https://stellar.expert/explorer/testnet/tx/a4af7610209e65994e942fe3efc5e518982cb00f9c58347ba3b4fdc74dac2e7a) |

In the other two cases the network turns the transaction away without recording it, so there is no link. Testnet is reset from time to time; run the demo for fresh links.

## Why it is needed

Stellar already lets an app stop sponsoring an account, but only if the account can pay the reserve itself. An account that was never used cannot, so the network answers `op_low_reserve` and the XLM stays locked. [why.test.ts](test/network/why.test.ts) shows this on live testnet, and then closes the same account with Reserve Return.

Services that hold a key to the account can simply merge it back. A wallet whose users hold their own keys cannot. The nearest tools we know, as of 26 December 2026:

| | Works when | Reserve Return instead |
|---|---|---|
| Stop sponsoring (built into Stellar) | the account can pay its own reserve | closes accounts that hold nothing |
| Closing tools: [LumenWipe](https://github.com/LumenWipe/lumenwipe), [Dustin](https://github.com/mkaya13/dustin) | the owner comes back and signs | takes that signature on day one |
| [Molt](https://github.com/wildanrhmn/molt) for wallets | the app renews the approval in every transaction the user sends, and checks the XLM itself | one signing lasts through normal use, and the network checks the XLM |
| [cavos-labs/reserve](https://github.com/cavos-labs/reserve) | the account can wait for its first payment | the address works from the start |

**How much is locked.** `npm run report` takes a random sample of mainnet, read-only. On 26 December 2026 it looked at 2,000 of the 2.65 million accounts that can hold USDC. From that we estimate **1.1 million accounts** that an app pays for, that nobody has used for 90 days, that hold at most crumbs, and that only their user can close. About **1.7 million XLM** is locked in them.

`npm run report -- <address>` looks at 200 random accounts of one sponsor:

| Sponsor | XLM locked in total | Idle for 90 days and empty | Same, but with token crumbs | Only the user's key can close |
|---|---|---|---|---|
| [GAUA...PNJU](https://stellar.expert/explorer/public/account/GAUA7XL5K54CC2DDGP77FJ2YBHRJLT36CPZDXWPM6MP7MANOGG77PNJU) | 2,168,411 | 68% | 5% | 100% |
| [GC3X...4HWR](https://stellar.expert/explorer/public/account/GC3XQ7GM6XO36MORCS2SRHHEC2G52FMO4FHPLKUG76EKMTF73ZRH4HWR) | 82,226 | 91% | 0% | 100% |

Not every large sponsor needs this. [GCZG...44JV](https://stellar.expert/explorer/public/account/GCZGSFPITKVJPJERJIVLCQK5YIHYTDXCY45ZHU3IRCUC53SXSCAL44JV) has locked 1,096,427 XLM, but other keys can already close 99% of the accounts we looked at. Reserve Return also cannot free XLM that is locked today; it keeps new accounts from adding to it.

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
| `npm run example` | A small wallet app, phone and server apart, that uses the package below |
| `npm test` | Unit tests, no network |
| `npm run test:network` | The rules above and their edge cases on live testnet, about two minutes |
| `npm run web:build` | Builds the browser demo as a static site in `dist/` |
| `npm run report` | Read-only estimate of the XLM locked on mainnet. Add `-- <address>` for one sponsor |

## Add it to your wallet

```
npm install github:yusufislamerdogan18-sudo/reserve-return @stellar/stellar-sdk
```

Your server and your phone app agree on one policy. Ship it inside the phone app; do not let the server send it.

```ts
const policy: Policy = {
  networkPassphrase: Networks.PUBLIC,
  sponsor: "G...",      // your account that pays the reserves
  guardIssuer: "G...",  // a new address that issues the guard token and does nothing else
  tokens: [{ asset: new Asset("USDC", "G..."), dust: 100_000n }], // up to 0.01 may be left behind
  dustStroops: 100_000n, // 0.01 XLM
  idleSeconds: 90 * 86_400,
};
```

**Once, before the first user:** send `guardIssuerOperations(policy)` in one transaction signed by the sponsor and the guard issuer, then run `checkGuardIssuer(horizon, policy)`. The sponsor also needs a trustline and a little of each token.

**For each user**, three steps. The user's key never leaves the phone, and the offer and the reply are plain JSON.

```ts
// server: prepare the opening and keep the offer. Nothing is paid yet
const offer = await offerOpening(horizon, address, policy);

// phone: check it, then sign it together with the closings
const reply = acceptOpening(offer, userKeys, policy);

// server, within 20 seconds, with the offer it kept: check the closings, save them, then pay
const answer = await openAccount(horizon, offer, reply, policy, {
  sponsor: sponsorKeys,
  save: (record) => db.put(record.account, record), // about 11 KB
});
```

Finish one opening before you offer the next: each takes the sponsor's next sequence number. If `openAccount` throws after `save`, `openingLanded` tells whether the account was opened.

**Once a day**, one job closes what nobody used:

```ts
for await (const result of sweep(horizon, db.records(), policy, { sponsor: sponsorKeys, guardIssuer: guardKeys }, {
  alsoCheck: holdsContractToken(sorobanRpc, ["C..."], policy), // contract tokens your app shows, if any
})) {
  if (result.action === "gone") await db.delete(result.account); // closed before, or never opened
}
```

Every other result means: keep the record, and the next sweep looks again. [examples/wallet-app.ts](examples/wallet-app.ts) is the whole thing in one file.

**What to tell the user.** They sign this on day one, so say it on the sign-up screen:

> Your account is free. We pay its 1.5 XLM deposit. If nobody uses the account for 90 days and it is empty, we may close it and take the deposit back. Stellar does not let us close it while it holds more than 0.01 XLM or 0.01 dollars; smaller crumbs go to us. Your key and your address stay yours.

## If the user comes back

Closing does not take the address away. We tried this on testnet ([return.test.ts](test/network/return.test.ts)):

- **A contract payment opens the address again by itself.** This is new in Protocol 26 of 2026 ([CAP-73](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0073.md)): when a contract sends enough XLM to an address without an account, the network creates the account. The same key works, and the old closings do not. Nobody sponsors it this time, so 1 XLM of the payment stays in it as its reserve.
- Your app can open the same address again, with new closings.
- A claimable balance that was waiting for the user is still there to claim.

## How it works

1. **Open.** The user's side checks the opening the app prepared, then signs it together with three closings, each in two versions: for an empty account and for one with token crumbs. The app checks the closings, then opens the account and pays the reserves ([accounts.ts](src/core/accounts.ts), [opening.ts](src/core/opening.ts), [verify.ts](src/core/verify.ts)).
2. **Wait.** A transaction from the user's account keeps the closing valid but restarts the 90 days (`minSeqAge`, CAP-21).
3. **Close.** The closing ([closing.ts](src/core/closing.ts)) places an offer that only fits an account with almost no XLM ([guard.ts](src/core/guard.ts)), removes it, removes the app's trustlines and merges the account. If token crumbs are left, the app first tops them up to exactly 0.01, and the closing sends that 0.01 back, because a payment signed in advance has a fixed amount. If any step fails, the account keeps everything it had.

There is no contract. The app stores six signed transactions per user (three attempts, two versions each) and runs a regular `sweep`. The user keeps the only key and can cancel every closing with one transaction (`buildOptOut`). While the account holds no XLM, someone else has to pay that fee with a fee bump.

## Limits

- It works for accounts opened with it. It cannot free XLM that is already locked.
- The network does not look at Soroban-only tokens, contract positions or claimable balances in this transaction. For contract tokens, give `sweep` the check `holdsContractToken` ([beyond.test.ts](test/network/beyond.test.ts)). An app that uses contract positions must write its own `alsoCheck`.
- Closing an account has to send its last XLM somewhere: up to 0.01 XLM goes to the sponsor. So do token crumbs, up to a limit the app sets per token (`dust`). The user agrees to both limits by signing.
- A closing that fails on the ledger is used up, costs the app a fee and restarts the 90 days. The user signs three, and `sweep` looks at both the user's and the app's account first so that this stays rare. The app's account needs about 1 spare XLM while a closing runs, and a little of each token to close accounts with crumbs.
- If the user removes the app's trustline, or anyone sends the account more than the limits, it stays open. A stranger can do that on purpose for less than a cent per account. It is even cheaper if the account has token crumbs and the stranger adds another one in the seconds between the app's top-up and the closing. Nobody gains or loses the user's money that way; the XLM stays locked, as it does today.
- Nobody can block all accounts through the guard token, because nobody else can hold it ([outsider.test.ts](test/network/outsider.test.ts)). This depends on the setup: create its issuer with `guardIssuerOperations` and run `checkGuardIssuer` before the first user.
- The network counts a transaction as use only if the user's account is its source. A fee bump paid by the app is fine. If the app puts a user's payment inside a transaction of its own, add `usedNow(user)` to it, or the 90 days do not restart ([beyond.test.ts](test/network/beyond.test.ts)). Receiving money does not restart them either, but the money itself blocks the closing.
- The network would also close an empty account to which the user added a second signer. `sweep` skips such accounts to be safe.
- Built and tested on testnet. Not audited, and not used by a wallet yet.
