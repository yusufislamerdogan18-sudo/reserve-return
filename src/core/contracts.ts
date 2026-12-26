import { Account, Address, BASE_FEE, Contract, type rpc, scValToNative, TransactionBuilder } from "@stellar/stellar-sdk";
import type { Policy } from "./types.ts";

/**
 * Contract tokens are not part of the account, so the network does not look at them when it closes one.
 * Give `sweep` this check for the token contracts your app shows. It only reads.
 */
export const holdsContractToken = (server: rpc.Server, contracts: string[], policy: Policy) =>
  async (user: string): Promise<string | undefined> => {
    for (const id of contracts) {
      const question = new TransactionBuilder(new Account(policy.sponsor, "0"), { fee: BASE_FEE, networkPassphrase: policy.networkPassphrase })
        .addOperation(new Contract(id).call("balance", new Address(user).toScVal())).setTimeout(30).build();
      const answer = await server.simulateTransaction(question);
      if (!("result" in answer) || !answer.result) throw new Error(`The contract ${id} did not tell its balance`);
      if (BigInt(scValToNative(answer.result.retval)) > 0n) return `holds a token of the contract ${id}`;
    }
  };
