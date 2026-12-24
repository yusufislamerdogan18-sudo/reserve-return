export interface ResultCodes {
  transaction?: string;
  inner_transaction?: string;
  operations?: string[];
}

/** Turns the network's refusal into a sentence. Unknown codes are shown as they are. */
export function explain(codes: ResultCodes): string {
  const ops = codes.operations ?? [];
  if (ops.includes("op_line_full")) return "The account holds XLM above the dust limit";
  if (ops.includes("op_invalid_limit")) return "The account holds a token balance, or its trustline is gone";
  if (ops.includes("op_has_sub_entries")) return "The account has other assets, offers or signers";
  switch (codes.inner_transaction ?? codes.transaction) {
    case "tx_bad_minseq_age_or_gap": return "The user was active too recently";
    case "tx_bad_auth": return "The transaction was changed after the user signed it";
    case "tx_bad_seq": return "This closing was already used or cancelled";
    case "tx_no_source_account": return "The account is already closed";
  }
  return `Refused by the network: ${JSON.stringify(codes)}`;
}
