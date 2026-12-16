/**
 * The backend replays a stored mutation result to any connection presenting
 * the same session ID and request ID, so session IDs must not be guessable.
 */
export function newSessionId() {
  const bytes = randomBytes(16);
  // RFC 9562 version 4 and variant bits.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  // `getRandomValues` rather than `randomUUID`: browsers only expose the latter
  // in secure contexts. React Native (including Expo) has no `crypto` global
  // unless the app installs a polyfill such as `react-native-get-random-values`,
  // so those apps fall back to `Math.random`.
  const crypto = (globalThis as { crypto?: Crypto }).crypto;
  if (typeof crypto?.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytes;
}
