// `reason` only shows up in request logs, so alerts and queries can tell the
// code paths apart.
export type LoginErrorReason =
  | "state_mismatch"
  | "callback_failed"
  | "auth_service_unavailable";

export function loginErrorPath(returnTo: string, reason: LoginErrorReason) {
  return `/login-error?${new URLSearchParams({ reason, returnTo })}`;
}
