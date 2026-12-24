import type { Asset } from "@stellar/stellar-sdk";

/** 0.01 XLM: covers the spam seen on mainnet, worth far less than one cent. */
export const DEFAULT_DUST = 100_000n;

/** Everything both sides must agree on before a user signs. */
export interface Policy {
  networkPassphrase: string;
  /** Account that pays the user's reserves and gets them back. */
  sponsor: string;
  /** Issuer of the throwaway guard token. Needs the AUTH_REVOCABLE flag. */
  guardIssuer: string;
  /** Trustlines the app opens for the user (for example USDC). */
  assets: Asset[];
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
}
