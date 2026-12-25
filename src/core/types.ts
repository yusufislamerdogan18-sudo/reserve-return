import type { Asset } from "@stellar/stellar-sdk";

/** 0.01 XLM: covers the spam seen on mainnet, worth far less than one cent. */
export const DEFAULT_DUST = 100_000n;

/** A token the app opens a trustline for, for example USDC. */
export interface AppToken {
  asset: Asset;
  /**
   * Amount (in 0.0000001 units) that may be left behind. It goes to the sponsor on closing.
   * Pick a value worth less than a cent: 0.01 suits a dollar token, not a bitcoin token.
   */
  dust: bigint;
}

/** Everything both sides must agree on before a user signs. */
export interface Policy {
  networkPassphrase: string;
  /** Account that pays the user's reserves and gets them back. */
  sponsor: string;
  /** Issuer of the throwaway guard token. Needs `GUARD_ISSUER_FLAGS`. */
  guardIssuer: string;
  /** Tokens the app opens a trustline for. The sponsor must hold a little of each to close accounts with crumbs. */
  tokens: AppToken[];
  /** Seconds without a user transaction before the account may be closed. */
  idleSeconds: number;
  /** XLM (in stroops) that may be left behind. It goes to the sponsor on closing. */
  dustStroops: bigint;
}

/** What the app stores per user. It cannot move funds: see `verifyClosing`. */
export interface ClosingRecord {
  account: string;
  /** Sequence number the account gets when it is opened. */
  openedAt: string;
  /** Closing transactions signed by the user, in the order they must be used. */
  closings: string[];
  /** The same closings for an account with token crumbs. The n-th uses the n-th sequence number too, so only one of the two can ever run. */
  crumbClosings: string[];
}
