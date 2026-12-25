import type { Horizon } from "@stellar/stellar-sdk";
import { guardAsset } from "./closing.ts";
import type { Policy } from "./types.ts";

/**
 * App side, once before the first opening: is the guard token out of everybody's reach?
 * Whoever got an authorized trustline before the flags were set could trade against the
 * guard offer and break every closing. Set the flags in the transaction that creates the issuer.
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
