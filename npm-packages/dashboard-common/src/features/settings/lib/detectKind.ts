// The detection runs in the dashboard so that a value stays in the browser
// until it is saved.
//
// TODO: replace these short lists with a maintained secret-detection library.
// When the name starts to count, the dashboard has to run the detection when
// the name settles too, not only the value: someone may paste the value first
// and type the name after.

// Prefixes of values that are credentials whatever the variable is called.
const SECRET_VALUE_PREFIXES = [
  "sk_live_",
  "sk_test_",
  "rk_live_",
  "rk_test_",
  // OpenAI (legacy `sk-…`, `sk-proj-…`, `sk-svcacct-…`) and Anthropic
  // (`sk-ant-…`) API keys.
  "sk-",
  "ghp_",
  "github_pat_",
  "xoxb-",
  "xoxp-",
  "-----BEGIN PRIVATE KEY-----",
  "-----BEGIN RSA PRIVATE KEY-----",
  "-----BEGIN EC PRIVATE KEY-----",
  "-----BEGIN OPENSSH PRIVATE KEY-----",
];

// Prefixes of keys that their providers publish to browsers (Stripe and
// Clerk publishable keys).
const CONFIG_VALUE_PREFIXES = ["pk_live_", "pk_test_"];

// A longer number can be a credential (an account number, a long PIN), so
// only whole numbers of up to 5 digits count as config: ports, timeouts,
// limits.
const SHORT_NUMBER = /^\d{1,5}$/;

const CONFIG_WORDS = new Set([
  "true",
  "false",
  "development",
  "production",
  "staging",
  "test",
  "debug",
  "info",
  "warn",
  "warning",
  "error",
]);

// An http(s) URL that is only an origin. A path, query, or fragment can carry
// a token (`https://hooks.slack.com/services/…`), and so can credentials in
// the URL (`https://user:password@host`).
function isBareOrigin(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "" &&
    !value.includes("?") &&
    !value.includes("#")
  );
}

export type DetectedKind = "secret" | "config" | "unknown";

/**
 * Whether the variable is clearly a secret, clearly config, or neither. Only
 * the value is checked for now.
 *
 * A wrong "secret" hides a value the person wanted to read, and a wrong
 * "config" shows a credential to everyone with access to the deployment, so
 * config takes stricter rules: anything that could carry a token is
 * "unknown".
 */
export function detectKind({
  value,
}: {
  name: string;
  value: string;
}): DetectedKind {
  if (SECRET_VALUE_PREFIXES.some((prefix) => value.startsWith(prefix))) {
    return "secret";
  }
  if (
    CONFIG_VALUE_PREFIXES.some((prefix) => value.startsWith(prefix)) ||
    SHORT_NUMBER.test(value) ||
    CONFIG_WORDS.has(value.toLowerCase()) ||
    isBareOrigin(value)
  ) {
    return "config";
  }
  return "unknown";
}
