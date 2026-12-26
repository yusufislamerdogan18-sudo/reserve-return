import { Operation } from "@stellar/stellar-sdk";
import type { DemoApp, DemoUser } from "../src/core/index.ts";

/** One thing that can happen to a user's account before the app tries to close it. */
export interface Case {
  label: string;
  /** Sends the real transaction behind the label and returns its hash. */
  send?: (app: DemoApp, user: DemoUser) => Promise<string>;
  /** Send it right before the closing instead of when the case is picked. */
  lastMoment?: boolean;
  /** Name of the transaction, used in its link and messages. */
  sent?: string;
  sending?: string;
  /** Usual time of the step, if it is not about 6 seconds. */
  seconds?: number;
  /** What came out of the transaction, when its link alone does not say it. */
  outcome?: string;
  ifClosed?: string;
  ifRefused: string;
}

const address = (user: DemoUser) => user.keys.publicKey();

export const CASES: readonly Case[] = [
  {
    label: "User never came back",
    ifRefused: "The account stays open.",
  },
  {
    label: "Got 0.0000001 XLM spam",
    send: (app, user) => app.sendXlm(address(user), "0.0000001"),
    sent: "payment",
    sending: "Sending 0.0000001 XLM to the account",
    ifClosed: "The 0.0000001 XLM of spam went to the app.",
    ifRefused: "The account stays open.",
  },
  {
    label: "Received 5 test dollars",
    send: (app, user) => app.sendDollars(address(user), "5"),
    sent: "payment",
    sending: "Sending 5 test dollars to the account",
    ifRefused: "The user keeps the 5 test dollars. The app's 1.5 XLM stays locked.",
  },
  {
    label: "Received 1 XLM",
    send: (app, user) => app.sendXlm(address(user), "1"),
    sent: "payment",
    sending: "Sending 1 XLM to the account",
    ifRefused: "The user keeps the 1 XLM. The app's 1.5 XLM stays locked.",
  },
  {
    label: "Used it just now",
    send: (app, user) => app.userSends(user.keys, [Operation.bumpSequence({ bumpTo: "0" })]),
    lastMoment: true,
    sent: "user's transaction",
    sending: "The user sends a transaction",
    ifRefused: "The user keeps the account. The app's 1.5 XLM stays locked.",
  },
  {
    label: "A stranger tries to block it",
    send: async (app) => (await app.strangerBlocks()).hash,
    sent: "offer",
    sending: "A stranger places an offer to block the closing",
    seconds: 10,
    outcome: "The network refused the stranger's offer.",
    ifClosed: "The network had refused the stranger's offer, so nothing stood in the way.",
    ifRefused: "The account stays open.",
  },
];
