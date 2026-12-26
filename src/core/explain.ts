import { GUARD_OFFER } from "./closing.ts";
import type { AccountView } from "./status.ts";

export interface ResultCodes {
  transaction?: string;
  inner_transaction?: string;
  operations?: string[];
}

const trim = (amount: string) => amount.replace(/\.?0+$/, "");

/**
 * Turns the network's refusal into a sentence. Unknown codes are shown as they are.
 * The verdict is the network's; `account`, read just before, only adds the amounts.
 */
export function explain(codes: ResultCodes, account?: AccountView): string {
  const ops = codes.operations ?? [];
  // Closings travel inside a fee bump. Everything else, like an opening or a top-up, has no inner result.
  if (codes.transaction === "tx_bad_seq") return "Another transaction of the sender was faster";
  if (codes.transaction === "tx_too_late") return "The transaction came too late";
  if (codes.transaction === "tx_failed" && ops.includes("op_line_full")) return "The receiving trustline is full";
  if (ops.includes("op_low_reserve")) return "The app's account is short of XLM for the guard's reserve";
  if (ops.includes("op_bad_auth")) return "The user's key alone can no longer close the account";
  if (ops.includes("op_immutable_set")) return "The user made the account immutable, so Stellar never closes it";
  if (ops.indexOf("op_line_full") > GUARD_OFFER) return "The app's own trustline is full";
  if (ops.includes("op_line_full")) {
    const xlm = account?.balances.find((b) => b.asset_type === "native");
    return `The account holds ${xlm ? `${trim(xlm.balance)} XLM, more than` : "XLM above"} the dust limit`;
  }
  if (ops.includes("op_underfunded")) return "A token balance changed while the app was closing the account";
  if (ops.includes("op_invalid_limit")) {
    if (!account) return "The account holds a token balance, or its trustline is gone";
    const token = account.balances.find((b) => b.asset_type !== "native" && Number(b.balance) > 0);
    return token
      ? `The account holds ${trim(token.balance)} ${token.asset_code ?? "pool shares"}`
      : "The app's trustline is gone from the account";
  }
  if (ops.includes("op_has_sub_entries")) return "The account has other assets, offers or data";
  if (ops.includes("op_seq_num_too_far")) return "The account is too new: Stellar closes it only a few ledgers after opening";
  switch (codes.inner_transaction ?? codes.transaction) {
    case "tx_bad_minseq_age_or_gap": return "The account has not been idle long enough";
    case "tx_bad_auth": return "The transaction was changed after the user signed it";
    case "tx_bad_seq": return "This closing was already used or cancelled";
    case "tx_no_source_account": return "The account is already closed";
  }
  return `Refused by the network: ${JSON.stringify(codes)}`;
}
