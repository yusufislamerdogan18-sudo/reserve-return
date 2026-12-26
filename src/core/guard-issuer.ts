import { type Horizon, Operation, type xdr } from "@stellar/stellar-sdk";
import { guardAsset } from "./closing.ts";
import { GUARD_ISSUER_FLAGS } from "./guard.ts";
import type { Policy } from "./types.ts";

/**
 * App side, once: creates the guard issuer with its flags already set. Put both operations
 * in one transaction from the sponsor and let the guard issuer sign it too. Costs 1 XLM.
 */
export const guardIssuerOperations = (policy: Policy): xdr.Operation[] => [
  Operation.createAccount({ destination: policy.guardIssuer, startingBalance: "1" }),
  Operation.setOptions({ source: policy.guardIssuer, setFlags: GUARD_ISSUER_FLAGS }),
];

/**
 * App side, once before the first opening: is the guard token out of everybody's reach?
 * Whoever got an authorized trustline before the flags were set could trade against the
 * guard offer and break every closing. `guardIssuerOperations` leaves no such gap.
 */
export async function checkGuardIssuer(server: Horizon.Server, policy: Policy): Promise<void> {
  const [{ flags }, { records }] = await Promise.all([
    server.loadAccount(policy.guardIssuer),
    server.assets().forCode(guardAsset(policy).getCode()).forIssuer(policy.guardIssuer).call(),
  ]);
  if (!flags.auth_required || !flags.auth_revocable) throw new Error("The guard issuer is missing GUARD_ISSUER_FLAGS");
  const holders = records.reduce((sum, { accounts }) => sum + accounts.authorized + accounts.authorized_to_maintain_liabilities, 0);
  if (holders) throw new Error("Someone can already hold the guard token: use a new guard issuer");
}
