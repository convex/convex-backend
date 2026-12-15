import { version } from "../index.js";
import { SignJwtOptions } from "./authentication.js";
import { performAsyncSyscall } from "./impl/syscall.js";

/**
 * Sign an ES256 JWT with this deployment's key.
 *
 * Call it from a mutation, action or HTTP action in the default Convex
 * runtime. It isn't available in `"use node"` actions yet. Queries can't sign
 * JWTs, since a token's `iat` and `exp` depend on the current time and a cached
 * query result could serve a stale token.
 *
 * ```ts
 * import { signJwt } from "convex/server";
 *
 * export const issueToken = action({
 *   args: {},
 *   handler: async () => {
 *     return await signJwt({
 *       claims: { aud: "https://api.example.com" },
 *       expiresInSeconds: 300,
 *     });
 *   },
 * });
 * ```
 *
 * Pass the `claims` and `expiresInSeconds` values that match your use case.
 * The `aud` claim is required: set it to the service that verifies the
 * token. `aud` only prevents misuse if that service checks that its own
 * identifier is in `aud`. A service that skips this check may accept a token
 * meant for another audience.
 *
 * Convex populates the header and sets the `iss`, `iat` and `exp` claims.
 * It also sets `jti` to a random string unless you pass your own non-empty
 * `jti`, e.g. to correlate tokens with your logs.
 *
 * The `iss` is `process.env.CONVEX_CLOUD_URL` for the app and
 * `${process.env.CONVEX_CLOUD_URL}/components/<name>` for a component.
 *
 * Anyone can verify these tokens against the public keys at
 * `${process.env.CONVEX_CLOUD_URL}/.well-known/jwks.json`.
 *
 * Claims are signed but not encrypted, so anyone holding the token can read
 * them.
 *
 * Prefer short token lifetimes: a token can't be revoked individually, and a
 * function can always sign a fresh one to reassert the claims. This API
 * allows a token to have a max expiration of 1 hour from issuance.
 *
 * Claims that start with `convex` or `cvx` (case insensitive) and the `nbf`
 * claim are reserved and may not be set.
 *
 * @returns The signed token, in JWS compact serialization.
 *
 * @public
 */
export async function signJwt(options: SignJwtOptions): Promise<string> {
  try {
    return await performAsyncSyscall("1.0/signJwt", { version, ...options });
  } catch (e: any) {
    // The Node executor rejects syscalls without the `requestId` that
    // `ctx`-based APIs send, which this function has no way to know.
    if (e.message?.startsWith(NODE_EXECUTOR_REJECTION)) {
      throw new Error(
        'signJwt() isn\'t available in "use node" actions yet. Call it from ' +
          "a mutation, or from an action in the default Convex runtime.",
      );
    }
    throw e;
  }
}

const NODE_EXECUTOR_REJECTION = "Invalid syscall.";
