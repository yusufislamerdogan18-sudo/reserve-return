# How we counted

Everything here is read-only and comes from the public mainnet server (Horizon). Run it yourself with `npm run report`. The code is in [report.ts](../src/core/report.ts).

## All of mainnet

On 26 December 2026, 2,651,116 mainnet accounts could hold USDC. We looked at 2,000 of them. To pick them, we jump to 200 random addresses and take the next 10 accounts after each. An account counts if all of this is true:

- somebody else pays its reserve,
- it holds at most 0.01 XLM and at most 0.01 of any token, and has no other entries,
- its user has sent no transaction for 90 days (if they never sent one: nothing in the account changed for 90 days),
- all keys other than the account's own are together too weak to close it.

From the sample we estimate about 1,120,000 such accounts, give or take 57,000 (95% range of the sample), with about 1,720,000 XLM locked. Accounts that cannot hold USDC are not counted.

Three things to know about this number:

- **It is mostly one app.** About 9 in 10 of these accounts were opened by one address, GAUA...PNJU in the table below. We do not know whose it is; it has no entry in the Stellar Expert directory.
- **It is still growing.** An account's sequence number tells in which ledger it was opened. In seven runs of the report on 26 December 2026, 14,000 accounts together, 8.3% of the accounts were unused in the sense above and opened in the last 12 months. That makes about 220,000, give or take 12,000. About eight in ten of these are from GAUA...PNJU again. The others in one run were paid for by 7 to 11 more sponsor accounts; one app can have several.
- **The ledger shows which keys can close an account, not who keeps them.** An app that holds its users' keys can close their accounts itself and does not need this. The directory lists GC3X...4HWR below as Decaf, with the tag "custodian".

## One sponsor

`npm run report -- <address>` looks at 200 random accounts of one app:

| Sponsor | XLM locked in total | Idle for 90 days and empty | Same, but with token crumbs | No other key can close |
|---|---|---|---|---|
| [GAUA...PNJU](https://stellar.expert/explorer/public/account/GAUA7XL5K54CC2DDGP77FJ2YBHRJLT36CPZDXWPM6MP7MANOGG77PNJU) | 2,168,411 | 68% | 5% | 100% |
| [GC3X...4HWR](https://stellar.expert/explorer/public/account/GC3XQ7GM6XO36MORCS2SRHHEC2G52FMO4FHPLKUG76EKMTF73ZRH4HWR) | 82,226 | 91% | 0% | 100% |

Not every large sponsor needs this. [GCZG...44JV](https://stellar.expert/explorer/public/account/GCZGSFPITKVJPJERJIVLCQK5YIHYTDXCY45ZHU3IRCUC53SXSCAL44JV) has locked 1,096,427 XLM, but for 99% of the accounts we looked at, somebody other than the user already holds a key that can close them. Reserve Return is not for them.

Reserve Return cannot free this XLM unless the user comes back and signs. It keeps new accounts from adding to it.
