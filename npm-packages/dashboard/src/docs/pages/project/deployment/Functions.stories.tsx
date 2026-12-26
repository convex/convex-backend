import { Meta, StoryObj } from "@storybook/nextjs";
import { useEffect } from "react";
import { ConvexReactClient } from "convex/react";
import { convexToJson, GenericId, jsonToConvex } from "convex/values";
import { EditorView } from "@codemirror/view";
import { mocked, screen, userEvent, waitFor, within } from "storybook/test";
import udfs from "@common/udfs";
import { mockConvexReactClient } from "@common/lib/mockConvexReactClient";
import { Module } from "system-udfs/convex/_system/frontend/common";
import type { Doc } from "system-udfs/convex/_generated/dataModel";
import { FunctionsView } from "@common/features/functions/components/FunctionsView";
import {
  cacheHitPercentage,
  latencyPercentiles,
  Timeseries,
  udfRate,
} from "@common/lib/appMetrics";
import { useGlobalReactClient } from "@common/features/functionRunner/lib/client";
import {
  useImpersonatedUser,
  useIsImpersonating,
} from "@common/features/functionRunner/components/RunHistory";
import { usePrettyReadonlyCode } from "@common/lib/usePrettyReadonlyCode";
import { stringifyValue } from "@common/lib/stringifyValue";
import { ReadonlyCode } from "@common/elements/ReadonlyCode";

// Fixed "now" so timestamps are stable.
const NOW = new Date("2026-08-01T14:25:00Z").getTime();

const mockModules: [string, Module][] = [
  [
    "channels.js",
    {
      functions: [
        {
          name: "create",
          lineno: 5,
          udfType: "Mutation",
          visibility: { kind: "public" },
        },
        {
          name: "list",
          lineno: 18,
          udfType: "Query",
          visibility: { kind: "public" },
        },
      ],
      sourcePackageId: "sourcePackage",
    },
  ],
  [
    "messages.js",
    {
      functions: [
        {
          name: "list",
          lineno: 6,
          udfType: "Query",
          visibility: { kind: "public" },
        },
        {
          name: "send",
          lineno: 21,
          udfType: "Mutation",
          visibility: { kind: "public" },
        },
      ],
      sourcePackageId: "sourcePackage",
    },
  ],
  [
    "users.js",
    {
      functions: [
        {
          name: "current",
          lineno: 4,
          udfType: "Query",
          visibility: { kind: "public" },
        },
      ],
      sourcePackageId: "sourcePackage",
    },
  ],
];

// `messages:list` takes `{ channel: v.string() }`.
const messagesListArgsValidator = JSON.stringify({
  type: "object",
  value: {
    channel: { fieldType: { type: "string" }, optional: false },
  },
});

const mockMessages = [
  {
    _id: "k27fv9xgn3c4wk8e2dpht1ja6m5byr0q" as GenericId<"messages">,
    _creationTime: NOW - 3_600_000,
    author: "Ari",
    body: "Hello world!",
    channel: "general",
  },
  {
    _id: "k27gm6bpz1d9xr3h5eqwt4ka8n7fyc2j" as GenericId<"messages">,
    _creationTime: NOW - 2_820_000,
    author: "Pepper",
    body: "Hello yourself :)",
    channel: "general",
  },
  {
    _id: "k27hn3ctw8e5yp6j2frvx1kb4m9gqd7a" as GenericId<"messages">,
    _creationTime: NOW - 540_000,
    author: "James",
    body: "Who invented avocado toast?",
    channel: "general",
  },
];

// The function runner subscribes to queries through its own client rather
// than the page's, so it gets a fake that answers every query with the
// messages above.
const mockRunnerClient = {
  watchQuery: () => ({
    localQueryResult: () => mockMessages,
    localQueryLogs: () => [],
    onUpdate: () => () => {},
  }),
} as unknown as ConvexReactClient;

/** One bucket per minute for the hour leading up to `NOW`. */
const NUM_BUCKETS = 60;
function bucketTime(i: number) {
  return new Date(NOW - (NUM_BUCKETS - 1 - i) * 60_000);
}

/** Smooth, deterministic variation in [-1, 1]. */
function wave(i: number, seed: number) {
  return (Math.sin(i * 0.31 + seed) + Math.sin(i * 0.087 + seed * 3)) / 2;
}

function timeseries(metric: (i: number) => number | null): Timeseries {
  return Array.from({ length: NUM_BUCKETS }, (_, i) => ({
    time: bucketTime(i),
    metric: metric(i),
  }));
}

// Minutes with failed calls, and how many failed.
const ERRORS_BY_BUCKET: Record<number, number> = { 14: 2, 15: 1, 38: 3, 51: 1 };

function mockMetrics() {
  // `udfRate` reports calls per second; the chart multiplies by 60.
  mocked(udfRate).mockImplementation(async ({ metric }) =>
    timeseries((i) =>
      metric === "errors"
        ? (ERRORS_BY_BUCKET[i] ?? 0) / 60
        : (55 + i * 0.4 + 14 * wave(i, 1)) / 60,
    ),
  );
  mocked(cacheHitPercentage).mockImplementation(async () =>
    timeseries((i) => 82 + 9 * wave(i, 2)),
  );
  // Latencies are in seconds.
  mocked(latencyPercentiles).mockImplementation(
    async ({ percentiles }) =>
      new Map(
        percentiles.map((percentile) => {
          const base = { 50: 0.011, 90: 0.024, 95: 0.033, 99: 0.061 }[
            percentile
          ]!;
          return [
            percentile,
            timeseries((i) => base * (1 + 0.25 * wave(i, 3 + percentile / 50))),
          ];
        }),
      ),
  );
}

const mockIdentity = {
  subject: "user_2g7np7Hrk0SN6b",
  issuer: "https://clerk.acme.dev",
  name: "Ari Trakh",
  email: "ari@acme.dev",
};

/**
 * Seeds the runner's "Act as a user" state, which is global and would
 * otherwise carry over from the previously viewed story. The identity editor
 * sizes itself to the identity it mounts with, so the identity is set here
 * rather than typed in after the box is checked.
 */
function SeedActAsUser() {
  const [, setIsImpersonating] = useIsImpersonating();
  const [, setImpersonatedUser] = useImpersonatedUser();
  useEffect(() => {
    setIsImpersonating(false);
    setImpersonatedUser(mockIdentity);
  }, [setIsImpersonating, setImpersonatedUser]);
  return null;
}

/**
 * Formats the runner's output on the main thread. The real hook formats in a
 * Web Worker, and when these stories run as part of the full story test suite,
 * new workers never start on the test page, so the output would never appear.
 */
function formatOutputSynchronously() {
  mocked(usePrettyReadonlyCode).mockImplementation((value, path, props) => {
    // The real hook sends the value to its worker as JSON, and that round trip
    // is what puts `_creationTime` before `_id`.
    const code =
      value === undefined
        ? undefined
        : stringifyValue(jsonToConvex(convexToJson(value)), true);
    return {
      loading: false,
      component: <ReadonlyCode path={path} code={code ?? ""} {...props} />,
      stringValue: code,
    };
  });
}

/** Replaces the contents of the runner's arguments editor. */
async function setArgumentsValue(runner: HTMLElement, value: string) {
  const view = await waitFor(() => {
    const editor = runner.querySelector<HTMLElement>(
      '[data-testid="objectEditor"] .cm-editor',
    );
    const found = editor && EditorView.findFromDOM(editor);
    if (!found) {
      throw new Error("No arguments editor");
    }
    return found;
  });
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: value },
  });
}

/**
 * Resolves once no editor in `container` has changed size for a few frames.
 *
 * The runner's argument editor fills a grid row whose height depends on the
 * editor's own size, and the editor re-measures it one resize
 * observation at a time. It takes a few frames to settle, and where it settles
 * depends on what else changed in the runner meanwhile, so interacting with the
 * runner before it has settled leaves its rows a fraction of a pixel off from
 * one run to the next.
 */
async function waitForEditorsToSettle(container: HTMLElement) {
  const STABLE_FRAMES = 10;
  let previous = "";
  let stableFrames = 0;
  while (stableFrames < STABLE_FRAMES) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const current = [
      ...container.querySelectorAll('[data-testid="objectEditor"]'),
    ]
      .map((editor) => {
        const { width, height } = editor.getBoundingClientRect();
        return `${width}x${height}`;
      })
      .join(",");
    stableFrames = current === previous ? stableFrames + 1 : 0;
    previous = current;
  }
}

async function openRunner(
  canvasElement: HTMLElement,
  { expand }: { expand: boolean },
) {
  const canvas = within(canvasElement);
  await userEvent.click(
    await canvas.findByRole("button", { name: "Run Function" }),
  );
  if (expand) {
    const dockedRunner = await screen.findByRole("complementary", {
      name: "Function runner",
    });
    // Expanding resets the arguments, so it comes before they are filled in.
    await userEvent.click(
      within(dockedRunner).getByRole("button", { name: "Expand" }),
    );
  }
  const runner = await screen.findByRole("complementary", {
    name: "Function runner",
  });
  await setArgumentsValue(runner, '{ channel: "general" }');
  await within(runner).findByText(/Who invented avocado toast\?/);
  await waitForEditorsToSettle(runner);
  return runner;
}

const meta = {
  component: FunctionsView,
  parameters: {
    layout: "fullscreen",
    nextjs: {
      router: {
        pathname: "/t/[team]/[project]/[deploymentName]/functions",
        route: "/t/[team]/[project]/[deploymentName]/functions",
        asPath:
          "/t/acme/my-amazing-app/happy-capybara-123/functions?function=messages:list",
        query: {
          team: "acme",
          project: "my-amazing-app",
          deploymentName: "happy-capybara-123",
          function: "messages:list",
        },
      },
    },
    docsPage: {
      registerQueryFakes: (
        client: ReturnType<typeof mockConvexReactClient>,
      ) => {
        client
          .registerQueryFake(
            udfs.modules.listForAllComponents,
            (): [null, [string, Module][]][] => [[null, mockModules]],
          )
          .registerQueryFake(udfs.modules.argsValidator, ({ function: f }) =>
            f === "messages:list" ? messagesListArgsValidator : null,
          )
          .registerQueryFake(udfs.paginatedDeploymentEvents.default, () => ({
            page: [
              {
                _id: "deploy1",
                _creationTime: bucketTime(37).getTime() + 12_000,
                action: "push_config",
                member_id: BigInt(1),
                metadata: {},
              } as unknown as Doc<"_deployment_audit_log">,
            ],
            isDone: true,
            continueCursor: "",
          }));
      },
    },
    a11y: { test: "todo" },
  },
  // Recharts measures tick labels to pick which ones fit, and caches each
  // measurement for the rest of the page's life. The dashboard font is a web
  // font that loads only once text first uses it, so charts that render before
  // it arrives keep fallback-font measurements, and the grid lines then land
  // somewhere else than on a run where the font won the race.
  loaders: [
    async () => {
      const { fontFamily } = getComputedStyle(document.body);
      await Promise.all(
        [400, 500].map((weight) =>
          document.fonts.load(`${weight} 11px ${fontFamily}`),
        ),
      );
    },
  ],
  beforeEach: () => {
    mockMetrics();
    formatOutputSynchronously();
    mocked(useGlobalReactClient).mockReturnValue([mockRunnerClient, 0]);

    const originalDateNow = Date.now;
    Date.now = () => NOW;

    return () => {
      Date.now = originalDateNow;
    };
  },
  render: () => (
    <>
      <SeedActAsUser />
      <FunctionsView />
    </>
  ),
} satisfies Meta<typeof FunctionsView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  parameters: {
    // Wide enough for the charts to sit in two columns, as on most screens.
    screenshotViewport: { width: 1440, height: 900 },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("Cache Hit Rate");
    // Each of the four charts loads its data asynchronously and replaces a
    // spinner.
    await waitFor(() => {
      const loadedCharts = [
        ...canvasElement.querySelectorAll(".recharts-wrapper"),
      ].filter((chart) =>
        chart.querySelector(".recharts-line, .recharts-area"),
      );
      if (loadedCharts.length < 4) {
        throw new Error("Charts not loaded yet");
      }
    });
  },
};

/** The function runner, opened from the "Run Function" button. */
export const RunFunction: Story = {
  parameters: {
    screenshotSelector: 'aside[aria-label="Function runner"]',
  },
  play: async ({ canvasElement }) => {
    await openRunner(canvasElement, { expand: false });
  },
};

/** The function runner's "Act as a user" box, checked. */
export const ActAsUser: Story = {
  parameters: {
    screenshotSelector:
      'aside[aria-label="Function runner"] div:has(> label[for="actAsUser"])',
  },
  play: async ({ canvasElement }) => {
    // Docked, the runner is 24rem tall, which cuts off the identity editor.
    const runner = await openRunner(canvasElement, { expand: true });
    await userEvent.click(within(runner).getByLabelText(/Act as a user/));
    await within(runner).findByText(/ari@acme\.dev/);
    await waitForEditorsToSettle(runner);
  },
};
