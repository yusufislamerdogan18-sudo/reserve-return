import { DEMO_IDLE_SECONDS, type DemoApp, type DemoUser } from "../../src/core/index.ts";

/** Idle time plus one ledger. */
export const idle = () => new Promise((done) => setTimeout(done, (DEMO_IDLE_SECONDS + 5) * 1000));

/** Tries to close without the app's own preview and returns why the network refused. */
export async function refusal(app: DemoApp, user: DemoUser): Promise<string> {
  const out = await app.close(user, true);
  if (out.action !== "submitted" || out.result.accepted) throw new Error(`Expected a refusal, got ${JSON.stringify(out)}`);
  return out.result.reason;
}

export const closed = { action: "submitted", result: { accepted: true } };
