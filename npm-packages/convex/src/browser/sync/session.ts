import { Logger } from "../logging.js";

// Module-level so apps that create several clients warn once per page load.
let warnedAboutMathRandomFallback = false;

/**
 * The backend replays a stored mutation result to any connection presenting
 * the same session ID and request ID, so session IDs must not be guessable.
 */
export function newSessionId(logger: Logger) {
  const bytes = randomBytes(16, logger);
  // RFC 9562 version 4 and variant bits.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function randomBytes(length: number, logger: Logger): Uint8Array {
  const bytes = new Uint8Array(length);
  // `getRandomValues` rather than `randomUUID`: browsers only expose the latter
  // in secure contexts. React Native (including Expo) has no `crypto` global
  // unless the app installs a polyfill such as `react-native-get-random-values`,
  // so those apps fall back to `Math.random`.
  const crypto = (globalThis as { crypto?: Crypto }).crypto;
  if (typeof crypto?.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    if (!warnedAboutMathRandomFallback) {
      warnedAboutMathRandomFallback = true;
      logger.warn(
        '`crypto.getRandomValues` is not available, so Convex session IDs are generated with `Math.random()`. To improve security in React Native, run `npm install react-native-get-random-values` and add `import "react-native-get-random-values";` at the top of your entry file, before creating the Convex client.',
      );
    }
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytes;
}
