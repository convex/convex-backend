import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DefaultLogger } from "../logging.js";
import { Long } from "../../vendor/long.js";
import {
  AuthenticationManager,
  AuthTokenFetcher,
} from "./authentication_manager.js";
import { LocalSyncState } from "./local_state.js";
import { Transition } from "./protocol.js";
import { monotonicMillis } from "./web_socket_manager.js";

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.sig`;
}

function makeTransition(
  startIdentity: number,
  endIdentity: number,
  clientClockSkew?: number,
): Transition {
  return {
    type: "Transition",
    startVersion: {
      querySet: 0,
      ts: Long.fromNumber(1),
      identity: startIdentity,
    },
    endVersion: { querySet: 0, ts: Long.fromNumber(2), identity: endIdentity },
    modifications: [],
    ...(clientClockSkew !== undefined ? { clientClockSkew } : {}),
  };
}

function setupManager(options?: {
  refreshTokenLeewaySeconds?: number;
  initialAuthTokenReuse?: boolean;
}) {
  const syncState = new LocalSyncState();
  const authenticate = vi.fn((token: string) => {
    const msg = syncState.setAuth(token);
    return msg.baseVersion;
  });
  const callbacks = {
    authenticate,
    stopSocket: vi.fn(async () => {}),
    tryRestartSocket: vi.fn(),
    pauseSocket: vi.fn(),
    resumeSocket: vi.fn(),
    clearAuth: vi.fn(),
  };
  const logger = new DefaultLogger({ verbose: true });
  const logs: string[] = [];
  logger.addLogLineListener((_level, ...args) => {
    logs.push(args.map(String).join(" "));
  });
  const manager = new AuthenticationManager(syncState, callbacks, {
    refreshTokenLeewaySeconds: options?.refreshTokenLeewaySeconds ?? 10,
    logger,
    initialAuthTokenReuse: options?.initialAuthTokenReuse ?? false,
  });
  return { manager, syncState, callbacks, logs };
}

describe("AuthenticationManager", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("schedules preemptive refetch when forced refetch returns the same token", async () => {
    const { manager, callbacks, logs } = setupManager();
    const nowSec = Math.floor(Date.now() / 1000);
    const token1 = makeJwt({ iat: nowSec, exp: nowSec + 60, sub: "user1" });
    const token2 = makeJwt({
      iat: nowSec + 50,
      exp: nowSec + 110,
      sub: "user1",
    });

    let callCount = 0;
    const fetchToken: AuthTokenFetcher = vi.fn(async () => {
      callCount++;
      // Handshake calls (initial + immediate forced refetch) both return token1.
      // Scheduled refetch before expiry returns a fresh token2.
      return callCount <= 2 ? token1 : token2;
    });
    const onAuthChange = vi.fn();

    await manager.setConfig(fetchToken, onAuthChange);
    expect(callbacks.authenticate).toHaveBeenCalledTimes(1);
    expect(callbacks.authenticate).toHaveBeenLastCalledWith(token1);

    // Server confirms token1 -> triggers immediate forced refetch which gets token1 again.
    manager.onTransition(makeTransition(0, 1));
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchToken).toHaveBeenCalledTimes(2);
    expect(fetchToken).toHaveBeenNthCalledWith(1, {
      forceRefreshToken: false,
    });
    expect(fetchToken).toHaveBeenNthCalledWith(2, {
      forceRefreshToken: true,
    });
    // Must not re-authenticate with the identical token or give up refetching.
    expect(callbacks.authenticate).toHaveBeenCalledTimes(1);
    expect(
      logs.some((line) =>
        line.includes("scheduled preemptive auth token refetching in 50000ms"),
      ),
    ).toBe(true);

    // Advancing to 50s (60s lifetime - 10s leeway) fires the scheduled refetch and rotates to token2.
    await vi.advanceTimersByTimeAsync(50_000);
    expect(fetchToken).toHaveBeenCalledTimes(3);
    expect(callbacks.authenticate).toHaveBeenCalledTimes(2);
    expect(callbacks.authenticate).toHaveBeenLastCalledWith(token2);

    // Confirming token2 schedules the next preemptive refetch.
    manager.onTransition(makeTransition(1, 2));
    expect(
      logs.filter((line) =>
        line.includes("scheduled preemptive auth token refetching in 50000ms"),
      ),
    ).toHaveLength(2);
  });

  test("accounts for clientClockSkew when forced refetch returns a cached same token", async () => {
    // Advance clock before first monotonicMillis() call to simulate a page open
    // for 30s before connecting.
    await vi.advanceTimersByTimeAsync(30_000);
    const { manager, logs } = setupManager();
    const nowSec = Math.floor(Date.now() / 1000);
    // Token was minted 30s ago and expires 30s from now (60s total lifetime).
    const cachedToken = makeJwt({
      iat: nowSec - 30,
      exp: nowSec + 30,
      sub: "user1",
    });

    const fetchToken: AuthTokenFetcher = vi.fn(async () => cachedToken);
    await manager.setConfig(fetchToken, vi.fn());

    // Client clock is 5s ahead of server clock (clientClockSkew = 5000ms),
    // computed from WebSocket Connect's clientTs = monotonicMillis().
    const serverNowMs = Date.now() - 5000;
    const clientClockSkew = monotonicMillis() - serverNowMs;
    manager.onTransition(makeTransition(0, 1, clientClockSkew));
    await vi.advanceTimersByTimeAsync(0);

    // Server remaining lifetime is 35s, minus 10s leeway = 25_000ms.
    expect(
      logs.some((line) =>
        line.includes("scheduled preemptive auth token refetching in 25000ms"),
      ),
    ).toBe(true);
  });

  test("stops refetching instead of spinning when scheduled refetch returns the same token", async () => {
    const { manager, logs } = setupManager();
    const nowSec = Math.floor(Date.now() / 1000);
    const token1 = makeJwt({ iat: nowSec, exp: nowSec + 60, sub: "user1" });

    const fetchToken: AuthTokenFetcher = vi.fn(async () => token1);
    await manager.setConfig(fetchToken, vi.fn());

    manager.onTransition(makeTransition(0, 1, 0));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchToken).toHaveBeenCalledTimes(2);

    // Scheduled refetch fires at 50s and still gets the same token1.
    await vi.advanceTimersByTimeAsync(50_000);
    expect(fetchToken).toHaveBeenCalledTimes(3);
    expect(
      logs.some((line) => line.includes('{"state":"notRefetching"}')),
    ).toBe(true);

    // Further timer advancement must not spin calling fetchToken.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchToken).toHaveBeenCalledTimes(3);
  });

  test("transitions to notRefetching if unchanged token is not schedulable", async () => {
    const { manager, logs } = setupManager();
    const nowSec = Math.floor(Date.now() / 1000);
    // Token lifetime of 2s is too short to schedule refetch.
    const shortToken = makeJwt({ iat: nowSec, exp: nowSec + 2, sub: "user1" });

    const fetchToken: AuthTokenFetcher = vi.fn(async () => shortToken);
    await manager.setConfig(fetchToken, vi.fn());

    manager.onTransition(makeTransition(0, 1));
    await vi.advanceTimersByTimeAsync(0);

    expect(
      logs.some((line) => line.includes('{"state":"notRefetching"}')),
    ).toBe(true);
  });
});
