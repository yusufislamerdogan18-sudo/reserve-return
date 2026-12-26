# Add it to your wallet

```
npm install github:yusufislamerdogan18-sudo/reserve-return @stellar/stellar-sdk
```

Your server and your phone app agree on one policy. Ship it inside the phone app; do not let the server send it.

```ts
const policy: Policy = {
  networkPassphrase: Networks.PUBLIC,
  sponsor: "G...",      // your account that pays the reserves
  guardIssuer: "G...",  // a new address that issues the guard token and does nothing else
  tokens: [{ asset: new Asset("USDC", "G..."), dust: 100_000n }], // up to 0.01 may be left behind; far less for a token like bitcoin
  dustStroops: 100_000n, // 0.01 XLM
  idleSeconds: 90 * 86_400,
};
```

**Once, before the first user:** send `guardIssuerOperations(policy)` in one transaction signed by the sponsor and the guard issuer, then run `checkGuardIssuer(horizon, policy)`. The sponsor also needs a trustline and a little of each token.

**For each user**, three steps. The user's key never leaves the phone, and the offer and the reply are plain JSON.

```ts
// server: prepare the opening and keep the offer. Nothing is paid yet
const offer = await offerOpening(horizon, address, policy);

// phone: look the address up, check the offer, then sign it together with the closings
const sequence = await currentSequence(horizon, address); // undefined for a new account
const reply = acceptOpening(offer, userKeys, policy, sequence);

// server, within 20 seconds, with the offer it kept: check the closings, save them, then pay
const answer = await openAccount(horizon, offer, reply, policy, {
  sponsor: sponsorKeys,
  save: (record) => db.put(recordId(record), record), // about 11 KB
});
```

**The phone must look the address up itself.** Do not take `sequence` from your server, and do not leave it out because the server says the account is new. The user would otherwise have to trust the server: for an account that already exists, a dishonest one could get closings that work at once, without the 90 days. The network would still refuse to close an account that holds more than the limits.

Keep each offer by session, not by address. Otherwise a stranger who asks for the same address replaces the user's offer, and the user has to start again.

Finish one opening before you offer the next, and send nothing else from the sponsor in between, sweeps included: each transaction takes the sponsor's next sequence number. If one gets in the way, the opening fails, nobody pays, and the user tries again. If `openAccount` throws after `save`, `openingLanded` tells whether the account was opened.

**Users you already have** can join the next time they open your app. The steps are the same. Two things must be true, or `offerOpening` throws: your sponsor pays for the account, and the account has a trustline for each token of the policy and no other entries. Joining is a small transaction of the user's own, and the app pays its fee. The 90 days start on that day.

This takes no sequence number of the sponsor, so many users can join at the same time. It also gives a user new closings when the old ones are used up. Offer it only then: every time, you store another 11 KB and pay another fee.

**Once a day**, one job closes what nobody used:

```ts
for await (const result of sweep(horizon, db.records(), policy, { sponsor: sponsorKeys, guardIssuer: guardKeys }, {
  alsoCheck: holdsContractToken(sorobanRpc, ["C..."], policy), // contract tokens your app shows, if any
})) {
  if (result.action === "gone" || result.action === "out-of-closings") await db.delete(recordId(result));
  if (result.action === "app-not-ready" || result.action === "failed") console.error(result); // something to fix on your side
}
```

`gone` means that this record can do nothing any more: the account was closed before or never opened, or the user has newer closings. It does not say that the account is closed. `failed` can also be a timeout; if the next sweep shows it again, look into it. `out-of-closings` means the app can no longer close it, for example because the user cancelled. Every other result means: keep the record, and the next sweep looks again. Store and delete records by `recordId`, not by address: a user who comes back gets a new record while the old one is still there. [examples/wallet-app.ts](../examples/wallet-app.ts) is the whole thing in one file.

**What to tell the user.** They sign this on day one, so say it on the sign-up screen:

> Your account is free. We pay its 1.5 XLM deposit. If nobody uses the account for 90 days and it is empty, we may close it and take the deposit back. Stellar does not let us close it while it holds more than 0.01 XLM or 0.01 dollars; smaller crumbs go to us. Your key and your address stay yours, but ordinary payments to the address fail until the account is opened again.

**About `npm audit`.** After the install, npm may report problems in `axios`. It comes with the Stellar SDK, not with this package. We build and test with a newer `axios`; to do the same, copy `overrides` from our [package.json](../package.json) into yours.
