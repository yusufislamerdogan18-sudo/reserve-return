/** The time ran out before a reply came. Says nothing about the result. */
export class OutOfTime extends Error {}

export function limit<T>(work: Promise<T>, seconds = 75): Promise<T> {
  let timer = 0;
  const alarm = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new OutOfTime()), seconds * 1000);
  });
  return Promise.race([work, alarm]).finally(() => clearTimeout(timer));
}

/** The RPC server reports errors as plain objects with a message. */
export const messageOf = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? error);
export const isOutage = (error: unknown) => error instanceof OutOfTime || error instanceof TypeError
  || (typeof error === "object" && error !== null && "response" in error)
  || /timeout|friendbot|network|fetch/i.test(messageOf(error));
