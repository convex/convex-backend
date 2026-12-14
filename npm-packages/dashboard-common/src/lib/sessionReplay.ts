// PostHog session replays mask all text by default (`maskTextSelector: "*"`,
// with `maskReplayText` as the mask function). Text is recorded only inside an
// element carrying `unmaskInReplays`, and never inside `REPLAY_MASK_CLASS`.
// Inputs stay masked everywhere through `maskAllInputs`.
//
// Ancestry is checked on the DOM, not the React tree, so a dialog, menu or
// tooltip that renders through a portal needs its own `unmaskInReplays`.

/** Spread onto a container whose static text is safe to record in replays. */
export const unmaskInReplays = { "data-ph-unmask": "" } as const;

/** Class for an element inside an unmasked container that shows customer
 *  values: bucket names, ARNs, secrets, table names. */
export const REPLAY_MASK_CLASS = "ph-mask";

// Hides customer identifiers that may still appear inside unmasked containers,
// most often in error messages relayed from AWS or the backend:
// - ARNs, whose account and resource parts identify the customer.
// - `s3://` URLs, which carry the bucket name.
// - AWS access key IDs.
// - 12-digit AWS account IDs, bare or grouped as the AWS console shows them.
// - AWS secret access keys: 40 characters that may include `/` and `+`.
// - PostHog API keys, whose `phc_`, `phs_` or `phx_` prefix ends the run of
//   letters and digits the next rule looks for.
// - Runs of 32+ letters or digits: S3 export External IDs, and the API keys
//   Datadog and Axiom issue. No English word is that long.
const SENSITIVE_PATTERN =
  /arn:aws[a-z-]*:\S+|s3:\/\/\S+|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b\d{12}\b|\b\d{4}-\d{4}-\d{4}\b|\b[A-Za-z0-9/+]{40}\b|\bph[csx]_[A-Za-z0-9]{16,}\b|\b[A-Za-z0-9]{32,}\b/g;

function mask(text: string) {
  return text.replace(/\S/g, "*");
}

/** `maskTextFn` for PostHog session recording. */
export function maskReplayText(text: string, element?: HTMLElement | null) {
  if (
    !element?.closest("[data-ph-unmask]") ||
    element.closest(`.${REPLAY_MASK_CLASS}`)
  ) {
    return mask(text);
  }
  return text.replace(SENSITIVE_PATTERN, mask);
}
