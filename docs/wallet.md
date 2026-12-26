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

// phone: check it, then sign it together with the closings
const reply = acceptOpening(offer, userKeys, policy);

// server, within 20 seconds, with the offer it kept: check the closings, save them, then pay
const answer = await openAccount(horizon, offer, reply, policy, {
  sponsor: sponsorKeys,
  save: (record) => db.put(recordId(record), record), // about 11 KB
});
```

Finish one opening before you offer the next, and send nothing else from the sponsor in between, sweeps included: each transaction takes the sponsor's next sequence number. If one gets in the way, the opening fails, nobody pays, and the user tries again. If `openAccount` throws after `save`, `openingLanded` tells whether the account was opened.

**Users you already have** can join the next time they open your app, if your sponsor pays for their account. The three steps stay the same, with one addition: the phone reads the account's sequence number from the network itself and passes it on. The closings then start to count only after the user's own transaction, so the 90 days start on that day.

```ts
// phone: the address already has an account
const { sequence } = await horizon.loadAccount(address);
const reply = acceptOpening(offer, userKeys, policy, sequence);
```

This takes no sequence number of the sponsor, so many users can join at the same time. It also gives a user new closings when the old ones are used up.

**Once a day**, one job closes what nobody used:

```ts
for await (const result of sweep(horizon, db.records(), policy, { sponsor: sponsorKeys, guardIssuer: guardKeys }, {
  alsoCheck: holdsContractToken(sorobanRpc, ["C..."], policy), // contract tokens your app shows, if any
})) {
  if (result.action === "gone" || result.action === "out-of-closings") await db.delete(recordId(result));
  if (result.action === "app-not-ready" || result.action === "failed") console.error(result); // something to fix on your side
}
```

`gone` means closed before, or never opened. `out-of-closings` means the app can no longer close it, for example because the user cancelled. Every other result means: keep the record, and the next sweep looks again. Store and delete records by `recordId`, not by address: a user who comes back gets a new record while the old one is still there. [examples/wallet-app.ts](../examples/wallet-app.ts) is the whole thing in one file.

**What to tell the user.** They sign this on day one, so say it on the sign-up screen:

> Your account is free. We pay its 1.5 XLM deposit. If nobody uses the account for 90 days and it is empty, we may close it and take the deposit back. Stellar does not let us close it while it holds more than 0.01 XLM or 0.01 dollars; smaller crumbs go to us. Your key and your address stay yours, but ordinary payments to the address fail until the account is opened again.

**About `npm audit`.** After the install, npm may report problems in `axios`. It comes with the Stellar SDK, not with this package. We build and test with a newer `axios`; to do the same, copy `overrides` from our [package.json](../package.json) into yours.
