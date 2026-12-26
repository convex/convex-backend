import { afterEach, expect, test, vi } from "vitest";
import { BaseConvexClient } from "./client.js";
import {
  nodeWebSocket,
  withInMemoryWebSocket,
} from "./client_node_test_helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("warns before unloading when a mutation is queued before the socket opens", async () => {
  const window = new EventTarget();
  vi.stubGlobal("window", window);

  await withInMemoryWebSocket(async ({ address }) => {
    const client = new BaseConvexClient(address, () => {}, {
      webSocketConstructor: nodeWebSocket,
    });
    try {
      expect(
        window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
      ).toBe(true);

      void client.mutation("messages:send", { body: "hello" });

      const event = new Event("beforeunload", { cancelable: true });
      // The client also writes the legacy returnValue string.
      Object.defineProperty(event, "returnValue", { writable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    } finally {
      await client.close();
    }
  });
});
