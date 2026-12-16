import { z } from "zod";
import { safeReturnTo } from "lib/returnTo";

// The OAuth `state` round-trips through AuthKit. `nonce` matches the
// browser's nonce cookie, which proves this browser started the login.
const OAuthStateSchema = z.object({
  nonce: z.string().min(1),
  returnTo: z.string().transform((value) => safeReturnTo(value, "/")),
});

const EncodedOAuthStateSchema = z
  .string()
  .transform((value, ctx) => {
    try {
      return JSON.parse(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "OAuth state is not JSON" });
      return z.NEVER;
    }
  })
  .pipe(OAuthStateSchema);

export type OAuthState = z.output<typeof OAuthStateSchema>;

export function encodeOAuthState(state: z.input<typeof OAuthStateSchema>) {
  return JSON.stringify(state);
}

export function parseOAuthState(value: unknown): OAuthState | null {
  const result = EncodedOAuthStateSchema.safeParse(value);
  return result.success ? result.data : null;
}
