// eslint-disable-next-line no-restricted-imports
import { writeSync } from "fs";
import { logMessage } from "../../bundler/log.js";

const AUTH_MD_MESSAGE =
  "You aren't logged in to Convex. Convex will run locally on this machine for now. If the user doesn't have a Convex account and wants to try Convex in the cloud, follow https://convex.dev/auth.md to get a cloud deployment they can claim later.";

let pending = false;

/**
 * Prints the message now and again at the end, because agents often pipe
 * `convex dev` through `tail`, which cuts off the first one.
 */
export function pointAtAuthMd(): void {
  logMessage(AUTH_MD_MESSAGE);
  if (pending) return;
  pending = true;
  process.once("exit", () => printAuthMdReminder());
}

export function printAuthMdReminder(
  // Synchronous, so it isn't lost when the process exits with stderr piped.
  write: (text: string) => void = (text) => writeSync(2, text),
): void {
  if (!pending) return;
  pending = false;
  try {
    write(AUTH_MD_MESSAGE + "\n");
  } catch {
    // stderr is closed.
  }
}
