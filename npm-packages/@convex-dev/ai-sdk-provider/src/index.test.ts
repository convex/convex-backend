import { embed, generateText } from "ai";
import { afterEach, expect, test, vi } from "vitest";
import { convexGateway } from "./index.js";

vi.mock("convex/server", () => ({
  getServiceToken: vi.fn().mockResolvedValue("test-token"),
}));

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test.each(["search_query", "search_document", undefined])(
  "forwards embedding input_type %s",
  async (inputType) => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(JSON.parse(String(init?.body))).toStrictEqual({
          model: "google/gemini-embedding-001",
          input: ["Convex"],
          encoding_format: "float",
          dimensions: 2,
          ...(inputType === undefined ? {} : { input_type: inputType }),
        });
        return jsonResponse({ data: [{ embedding: [0.1, 0.2] }] });
      },
    );
    vi.stubGlobal("fetch", fetch);

    const result = await embed({
      model: convexGateway.embeddingModel("google/gemini-embedding-001"),
      value: "Convex",
      providerOptions: {
        convexGateway: { input_type: inputType, dimensions: 2 },
      },
      maxRetries: 0,
    });
    expect(result.embedding).toEqual([0.1, 0.2]);
  },
);

test.each([
  {
    data: new Uint8Array([0, 1, 2]),
    url: "data:video/mp4;base64,AAEC",
  },
  {
    data: new URL("https://www.youtube.com/watch?v=example"),
    url: "https://www.youtube.com/watch?v=example",
  },
])("sends a video file as $url", async ({ data, url }) => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toMatch(/\/v1\/chat\/completions$/);
    expect(JSON.parse(String(init?.body)).messages).toStrictEqual([
      {
        role: "user",
        content: [
          { type: "video_url", video_url: { url } },
          { type: "text", text: "Describe this video" },
        ],
      },
    ]);
    return jsonResponse({
      choices: [
        {
          message: { role: "assistant", content: "A video" },
          finish_reason: "stop",
        },
      ],
    });
  });
  vi.stubGlobal("fetch", fetch);

  const result = await generateText({
    model: convexGateway("google/gemini-2.5-flash"),
    messages: [
      {
        role: "user",
        content: [
          { type: "file", data, mediaType: "video/mp4" },
          { type: "text", text: "Describe this video" },
        ],
      },
    ],
    maxRetries: 0,
  });
  expect(result.text).toBe("A video");
  expect(fetch).toHaveBeenCalledTimes(1);
});
