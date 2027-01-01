import { beforeEach, expect, test, vi } from "vitest";
import { promisify } from "util";
import { oneoffContext } from "../../../bundler/context.js";
import { ensureBackendBinaryDownloaded } from "./download.js";
import { runLocalBackend } from "./run.js";
import { handlePotentialUpgradeAndStart } from "./upgrade.js";

const { keygen } = vi.hoisted(() => ({
  keygen:
    vi.fn<(path: string, args: string[]) => Promise<{ stdout: string }>>(),
}));

vi.mock("child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("child_process")>()),
  execFile: Object.assign(vi.fn(), { [promisify.custom]: keygen }),
}));
vi.mock("./download.js", () => ({
  ensureBackendBinaryDownloaded: vi.fn(),
}));
vi.mock("./filePaths.js", () => ({ saveDeploymentConfig: vi.fn() }));
vi.mock("./run.js", () => ({ runLocalBackend: vi.fn() }));

const startArgs = {
  deploymentKind: "anonymous" as const,
  deploymentName: "anonymous-test",
  oldVersion: null,
  newBinaryPath: "pinned-backend",
  newVersion: "precompiled-2026-10-22-1447815",
  ports: { cloud: 3210, site: 3211 },
  existingCredentials: null,
  forceUpgrade: false,
  cloudProjectId: undefined,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(runLocalBackend).mockResolvedValue({ cleanupHandle: "cleanup" });
});

test("starts a new deployment using only the pinned binary when it supports keygen", async () => {
  const ctx = await oneoffContext({ skipAuth: true });
  keygen.mockResolvedValue({ stdout: "pinned-admin-key\n" });
  vi.mocked(ensureBackendBinaryDownloaded).mockRejectedValue(
    new Error("Latest release is unreachable"),
  );

  await expect(handlePotentialUpgradeAndStart(ctx, startArgs)).resolves.toEqual(
    {
      cleanupHandle: "cleanup",
      adminKey: "pinned-admin-key",
    },
  );
  expect(keygen).toHaveBeenCalledWith(
    startArgs.newBinaryPath,
    expect.arrayContaining(["keygen", "admin-key"]),
  );
  expect(ensureBackendBinaryDownloaded).not.toHaveBeenCalled();
});

test("uses the latest binary for keygen when the pinned binary lacks the subcommand", async () => {
  const ctx = await oneoffContext({ skipAuth: true });
  keygen
    .mockRejectedValueOnce(new Error("unrecognized subcommand 'keygen'"))
    .mockResolvedValueOnce({ stdout: "fallback-admin-key\n" });
  vi.mocked(ensureBackendBinaryDownloaded).mockResolvedValue({
    binaryPath: "latest-backend",
    version: "precompiled-2026-11-21-cf39368",
  });

  await expect(handlePotentialUpgradeAndStart(ctx, startArgs)).resolves.toEqual(
    {
      cleanupHandle: "cleanup",
      adminKey: "fallback-admin-key",
    },
  );
  expect(ensureBackendBinaryDownloaded).toHaveBeenCalledWith(ctx, {
    kind: "latest",
  });
  expect(keygen.mock.calls.map(([binary]) => binary)).toEqual([
    startArgs.newBinaryPath,
    "latest-backend",
  ]);
  expect(keygen).toHaveBeenLastCalledWith(
    "latest-backend",
    expect.arrayContaining(["keygen", "admin-key"]),
  );
  expect(runLocalBackend).toHaveBeenCalledWith(
    ctx,
    expect.objectContaining({ binaryPath: startArgs.newBinaryPath }),
  );
});
