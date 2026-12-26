import { type FeeBumpTransaction, Horizon, Networks, NotFoundError, type Transaction } from "@stellar/stellar-sdk";
import { explain, type ResultCodes } from "./explain.ts";

export const TESTNET = {
  horizon: "https://horizon-testnet.stellar.org",
  rpc: "https://soroban-testnet.stellar.org",
  friendbot: "https://friendbot.stellar.org",
  passphrase: Networks.TESTNET,
  explorer: "https://stellar.expert/explorer/testnet",
};

export type Submission =
  | { accepted: true; hash: string }
  | { accepted: false; hash: string; reason: string; codes: ResultCodes };

export const hashHex = (tx: Transaction | FeeBumpTransaction): string =>
  Array.from(tx.hash(), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The network turned the transaction away for reasons that say nothing about the user's account. */
const NOT_AN_ANSWER: Record<string, string> = {
  tx_insufficient_fee: "The network is busy",
  tx_internal_error: "The network had an internal error",
  tx_insufficient_balance: "The app's account cannot pay the fee",
};

/** Submits and returns the network's answer. Only a real refusal becomes `accepted: false`. */
export async function submit(server: Horizon.Server, tx: Transaction | FeeBumpTransaction): Promise<Submission> {
  const hash = hashHex(tx);
  try {
    // The sponsor closes its own accounts, so a memo rule on it must not stop them.
    await server.submitTransaction(tx, { skipMemoRequiredCheck: true });
    return { accepted: true, hash };
  } catch (error) {
    const codes = (error as { response?: { data?: { extras?: { result_codes?: ResultCodes } } } })
      .response?.data?.extras?.result_codes;
    if (!codes) throw error; // timeout or outage: the outcome is unknown, do not call it a refusal
    const why = NOT_AN_ANSWER[codes.transaction ?? ""];
    if (why) throw new Error(`${why} (${codes.transaction})`, { cause: error });
    return { accepted: false, hash, reason: explain(codes), codes };
  }
}

export const latestLedger = async (server: Horizon.Server): Promise<number> =>
  (await server.ledgers().order("desc").limit(1).call()).records[0]!.sequence;

export async function findAccount(server: Horizon.Server, address: string): Promise<Horizon.AccountResponse | undefined> {
  try {
    return await server.loadAccount(address);
  } catch (error) {
    if (error instanceof NotFoundError) return undefined;
    throw error;
  }
}

export async function fund(address: string): Promise<void> {
  const response = await fetch(`${TESTNET.friendbot}?addr=${encodeURIComponent(address)}`);
  if (!response.ok) throw new Error(`Friendbot answered ${response.status}`);
}
