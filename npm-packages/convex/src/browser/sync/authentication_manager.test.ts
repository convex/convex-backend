import { afterEach, expect, test, vi } from "vitest";
import { Long } from "../../vendor/long.js";
import { BaseConvexClient } from "./client.js";
import {
  nodeWebSocket,
  withInMemoryWebSocket,
} from "./client_node_test_helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

function jwt(issuedAt: number) {
  const claims = { iat: issuedAt, exp: issuedAt + 60 };
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

test.each([
  ["zero skew", 0, 0, false],
  ["repeated near-expiry tokens", 0, 0, true],
  ["positive skew and a wall-clock jump", 5_000, 120_000, false],
  ["no skew sample and a wall-clock jump", undefined, 120_000, false],
] as const)(
  "refreshes a fresh token before expiry with %s",
  async (_, skew, jump, nearExpiry) => {
    vi.useFakeTimers({
      toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
    });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

    await withInMemoryWebSocket(async ({ address, receive, send }) => {
      const client = new BaseConvexClient(address, () => {}, {
        webSocketConstructor: nodeWebSocket,
        logger: false,
      });
      try {
        const connect = await receive();
        expect(connect.type).toBe("Connect");
        if (connect.type !== "Connect" || connect.clientTs === undefined) {
          throw new Error("Missing Connect timestamp");
        }
        expect(await receive()).toMatchObject({ type: "ModifyQuerySet" });

        const issuedAt = (connect.clientTs - (skew ?? 0)) / 1000;
        const fetchToken = vi
          .fn(async (): Promise<string | null> => null)
          .mockResolvedValueOnce(jwt(issuedAt - 1))
          .mockResolvedValueOnce(jwt(issuedAt));
        if (nearExpiry) {
          fetchToken.mockResolvedValueOnce(jwt(issuedAt + 1));
        }
        client.setAuth(fetchToken, () => {});
        expect(await receive()).toMatchObject({
          type: "Authenticate",
          baseVersion: 0,
        });

        const confirmAuth = (baseVersion: number) => {
          const version = (identity: number) => ({
            identity,
            querySet: 0,
            ts: Long.fromNumber(identity),
          });
          send({
            type: "Transition",
            startVersion: version(baseVersion),
            endVersion: version(baseVersion + 1),
            modifications: [],
            ...(skew === undefined ? {} : { clientClockSkew: skew }),
          });
        };
        confirmAuth(0);
        expect(await receive()).toMatchObject({
          type: "Authenticate",
          baseVersion: 1,
        });

        await vi.advanceTimersByTimeAsync(nearExpiry ? 55_000 : 20_000);
        vi.setSystemTime(Date.now() + jump);
        const confirmed = new Promise<void>((resolve) => {
          client.addOnTransitionHandler(() => resolve());
        });
        confirmAuth(1);
        await confirmed;

        if (nearExpiry) {
          await vi.advanceTimersByTimeAsync(0);
          expect(fetchToken).toHaveBeenCalledTimes(3);
          expect(await receive()).toMatchObject({
            type: "Authenticate",
            baseVersion: 2,
          });
          const nextConfirmed = new Promise<void>((resolve) => {
            client.addOnTransitionHandler(() => resolve());
          });
          confirmAuth(2);
          await nextConfirmed;
          await vi.advanceTimersByTimeAsync(999);
          expect(fetchToken).toHaveBeenCalledTimes(3);
          await vi.advanceTimersByTimeAsync(1);
          expect(fetchToken).toHaveBeenCalledTimes(4);
          return;
        }

        await vi.advanceTimersByTimeAsync(29_999);
        expect(fetchToken).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(fetchToken).toHaveBeenCalledTimes(3);
        expect(fetchToken).toHaveBeenLastCalledWith({
          forceRefreshToken: true,
        });
      } finally {
        await client.close();
      }
    });
  },
);
