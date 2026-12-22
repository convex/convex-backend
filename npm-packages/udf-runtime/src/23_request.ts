import { throwNotImplementedMethodError } from "./helpers.js";
import { toUSVString } from "./00_url.js";
import { Blob } from "./09_file.js";
import { BodyInit, convertBodyInit, extractBody } from "./22_body.js";
import inspect from "object-inspect";
import { parseFormData, FormData } from "./21_formdata.js";
import {
  constructStreamId,
  extractStream,
  ReadableStream,
} from "./06_streams.js";

// The methods that normalization uppercases. Every other method, `PATCH`
// included, keeps its case. https://fetch.spec.whatwg.org/#concept-method-normalize
const NORMALIZED_METHODS = ["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"];

export interface RequestInit {
  /** A string to set request's method. */
  method?: string;
  /** A Headers object, an object literal, or an array of two-item arrays to set request's headers. */
  headers?: HeadersInit;
  /** A BodyInit object or null to set request's body. */
  body?: BodyInit | null;
  /** A string to indicate whether the request will use CORS, or will be restricted to same-origin URLs. Sets request's mode. */
  //mode?: RequestMode;
  /** A string indicating whether credentials will be sent with the request always, never, or only when sent to a same-origin URL. Sets request's credentials. */
  //credentials?: RequestCredentials;
  /** A string indicating how the request will interact with the browser's cache to set request's cache. */
  //cache?: RequestCache;
  /** A string indicating whether request follows redirects, results in an error upon encountering a redirect, or returns the redirect (in an opaque fashion). Sets request's redirect. */
  redirect?: RequestRedirect;
  /** A string whose value is a same-origin URL, "about:client", or the empty string, to set request's referrer. */
  referrer?: string;
  /** A referrer policy to set request's referrerPolicy. */
  referrerPolicy?: ReferrerPolicy;
  /** A cryptographic hash of the resource to be fetched by request. Sets request's integrity. */
  //integrity?: string;
  /** A boolean to set request's keepalive. */
  keepalive?: boolean;
  /** An AbortSignal to set request's signal. */
  signal?: AbortSignal | null;
  //priority?: "high" | "low" | "auto";
}

const _contentLength = Symbol("[[contentLength]]");

const REDIRECT_MODES: readonly RequestRedirect[] = [
  "follow",
  "error",
  "manual",
];

// https://w3c.github.io/webappsec-referrer-policy/#enumdef-referrerpolicy
const REFERRER_POLICIES: readonly ReferrerPolicy[] = [
  "",
  "no-referrer",
  "no-referrer-when-downgrade",
  "same-origin",
  "origin",
  "strict-origin",
  "origin-when-cross-origin",
  "strict-origin-when-cross-origin",
  "unsafe-url",
];

// WebIDL enum conversion: ToString (which throws a TypeError for a Symbol),
// then reject anything outside the enum.
const convertEnum = <T extends string>(
  value: unknown,
  values: readonly T[],
  typeName: string,
): T => {
  const s = `${value as any}`;
  if (!(values as readonly string[]).includes(s)) {
    throw new TypeError(
      `Failed to construct 'Request': The provided value '${s}' is not a valid enum value of type ${typeName}.`,
    );
  }
  return s as T;
};

// A request's referrer: no referrer, the environment's default ("client"), or
// a serialized URL.
type Referrer = "no-referrer" | "client" | { url: string };

// The `referrer` steps of the `Request` constructor, for an `init.referrer`
// already converted to a USVString.
// https://fetch.spec.whatwg.org/#dom-request
const parseReferrer = (value: string): Referrer => {
  if (value === "") {
    return "no-referrer";
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(
      `Failed to construct 'Request': Referrer '${value}' is not a valid URL.`,
    );
  }
  // The spec also falls back to "client" for a URL on another origin than the
  // environment's. Convex functions have no origin, so, as in Node.js, any
  // other URL is kept.
  if (parsed.protocol === "about:" && parsed.pathname === "client") {
    return "client";
  }
  return { url: parsed.href };
};

const validateURL = (s: string | URL) => {
  const url = new URL(s);
  const protocol = url.protocol;
  if (protocol !== "http:" && protocol !== "https:") {
    throw new TypeError(
      `Unsupported URL scheme -- http and https are supported (scheme was ${protocol.slice(0, protocol.length - 1)})`,
    );
  }
  return url.href;
};

export class Request {
  private readonly _headers: Headers;
  private readonly _url: string;
  private readonly _method: string;
  private _bodyStream: ReadableStream | null = null;
  private _bodyUsed = false;
  // `#` fields make the getters below throw a TypeError when `this` isn't a
  // Request, as WebIDL requires.
  #signal: AbortSignal;
  readonly #redirect: RequestRedirect;
  private _referrer: Referrer;
  // Only reported by the getter: `fetch` never sends a `Referer` header, so
  // there is nothing for the policy to apply to.
  readonly #referrerPolicy: ReferrerPolicy;
  // Only reported by the getter: a function's outgoing requests end with the
  // function, so `fetch` has nothing to keep alive.
  readonly #keepalive: boolean;
  [_contentLength]: number | null;

  constructor(input: string | URL | Request, options?: RequestInit) {
    if (input === undefined) {
      throw new TypeError("Request URL is undefined");
    }
    // WebIDL converts the arguments before any constructor steps run: `input`
    // (a USVString unless it's a Request), then the `init` members in
    // lexicographic order, reading each exactly once, since `init` may have
    // getters that observe the order or return a different value each time.
    const inputUrl = input instanceof Request ? null : `${input}`;
    // Convex ignores some `init` members, but each one present still makes
    // `init` non-empty, so they are read (for presence only) in their place
    // in the order. Every name is read: no short-circuiting. A `Request` used
    // as `init` is skipped: its getters for these members throw uncatchable
    // "not implemented" errors, and its `headers` and `method` already make
    // `init` non-empty.
    const hasIgnoredMember = (names: string[]) =>
      options instanceof Request
        ? false
        : names
            .map((name) => (options as any)?.[name] !== undefined)
            .includes(true);
    const rawBody = options?.body;
    const initBody =
      rawBody === undefined || rawBody === null
        ? null
        : convertBodyInit(rawBody);
    let ignoredMemberPresent = hasIgnoredMember([
      "cache",
      "credentials",
      "duplex",
    ]);
    const initHeaders = options?.headers;
    ignoredMemberPresent =
      hasIgnoredMember(["integrity"]) || ignoredMemberPresent;
    const rawKeepalive = options?.keepalive;
    const initKeepalive =
      rawKeepalive === undefined ? undefined : !!rawKeepalive;
    const initMethod = options?.method;
    ignoredMemberPresent =
      hasIgnoredMember(["mode", "priority"]) || ignoredMemberPresent;
    const rawRedirect = options?.redirect;
    const initRedirect =
      rawRedirect === undefined
        ? undefined
        : convertEnum(rawRedirect, REDIRECT_MODES, "RequestRedirect");
    const rawReferrer = options?.referrer;
    const initReferrer =
      rawReferrer === undefined ? undefined : toUSVString(rawReferrer);
    const rawReferrerPolicy = options?.referrerPolicy;
    const initReferrerPolicy =
      rawReferrerPolicy === undefined
        ? undefined
        : convertEnum(rawReferrerPolicy, REFERRER_POLICIES, "ReferrerPolicy");
    const initSignal = options?.signal;
    ignoredMemberPresent = hasIgnoredMember(["window"]) || ignoredMemberPresent;

    this[_contentLength] = null;
    // By default, the signal never aborts.
    this.#signal = new AbortSignal();
    if (input instanceof Request) {
      // Copy initial values from the request. Options can still override them.
      this._url = validateURL(input.url);
      this._method = input.method;
      this._headers = new Headers(input.headers);
      this.#signal = input.signal;
      this.#redirect = input.#redirect;
      this._referrer = input._referrer;
      this.#referrerPolicy = input.#referrerPolicy;
      this.#keepalive = input.#keepalive;
    } else {
      this._url = validateURL(inputUrl!);
      // Use default values.
      this._method = "GET";
      this._headers = new Headers([]);
      this.#redirect = "follow";
      this._referrer = "client";
      this.#referrerPolicy = "";
      this.#keepalive = false;
    }
    // A non-empty `init` makes the request a new one rather than a copy, so it
    // goes back to the default referrer and referrer policy before
    // `init.referrer` and `init.referrerPolicy` apply. An explicit
    // `body: null` counts: WebIDL treats only `undefined` as absent.
    if (
      rawBody !== undefined ||
      initHeaders !== undefined ||
      initKeepalive !== undefined ||
      initMethod !== undefined ||
      initRedirect !== undefined ||
      initReferrer !== undefined ||
      initReferrerPolicy !== undefined ||
      initSignal !== undefined ||
      ignoredMemberPresent
    ) {
      this._referrer = "client";
      this.#referrerPolicy = "";
    }
    if (initRedirect !== undefined) {
      this.#redirect = initRedirect;
    }
    if (initReferrer !== undefined) {
      this._referrer = parseReferrer(initReferrer);
    }
    if (initReferrerPolicy !== undefined) {
      this.#referrerPolicy = initReferrerPolicy;
    }
    if (initKeepalive !== undefined) {
      this.#keepalive = initKeepalive;
    }

    if (typeof initMethod === "string") {
      if (NORMALIZED_METHODS.includes(initMethod.toUpperCase())) {
        this._method = initMethod.toUpperCase();
      } else {
        this._method = initMethod;
      }
    }
    if (initHeaders !== undefined) {
      this._headers = new Headers(initHeaders);
    }
    if (initSignal !== undefined && initSignal !== null) {
      this.#signal = initSignal;
    }

    if (initBody !== null) {
      if (this._method === "GET" || this._method === "HEAD") {
        throw new TypeError(
          "Failed to construct 'Request': Request with GET/HEAD method cannot have body.",
        );
      }
      if (this.#keepalive && initBody instanceof ReadableStream) {
        throw new TypeError(
          "Failed to construct 'Request': keepalive cannot be used with a ReadableStream body.",
        );
      }

      const { stream, contentType, contentLength } = extractBody(initBody);
      if (this._headers.get("content-type") === null && contentType !== null) {
        this._headers.set("content-type", contentType);
      }
      if (contentLength !== null) {
        this[_contentLength] = contentLength;
      } else if (this._headers.get("content-length") !== null) {
        this[_contentLength] = Number(this._headers.get("content-length"));
      }
      this._bodyStream = stream;
    } else if (input instanceof Request) {
      // We don't consume the body in the input, if there are overrides.
      this._bodyStream = input._bodyStream;
      input._markBodyUsed("new Request()");
    } else {
      this._bodyStream = null;
    }
  }

  private _markBodyUsed(method: string) {
    if (this._bodyUsed) {
      throw new TypeError(
        `Failed to execute '${method}' on 'Request': body stream already read`,
      );
    }
    // Apparently, using the body multiple times if there is no body is fine.
    if (this._bodyStream !== null) {
      this._bodyUsed = true;
    }
  }

  private async _blob() {
    if (this._bodyStream === null) {
      return Promise.resolve(new Blob());
    }
    const type = this.headers.get("content-type") ?? "";
    if (this[_contentLength] !== null) {
      return Blob.fromStream(this._bodyStream, this[_contentLength], type);
    }
    const reader = this._bodyStream.getReader();
    const chunks: Uint8Array[] = [];
    const read = async (): Promise<void> => {
      const { done, value } = await reader.read();
      if (!done && value) {
        chunks.push(value);
        return read();
      }
    };
    await read();
    return new Blob(chunks, { type });
  }

  get headers() {
    return this._headers;
  }

  get url() {
    return this._url;
  }

  get method() {
    return this._method;
  }

  get referrer() {
    const referrer = this._referrer;
    if (referrer === "no-referrer") {
      return "";
    }
    if (referrer === "client") {
      return "about:client";
    }
    return referrer.url;
  }

  get bodyUsed() {
    return this._bodyUsed;
  }

  async blob(): Promise<Blob> {
    this._markBodyUsed("blob");
    const blob = await this._blob();
    return blob;
  }

  async text(): Promise<string> {
    this._markBodyUsed("text");
    const blob = await this._blob();
    return blob.text();
  }

  async json(): Promise<any> {
    this._markBodyUsed("json");
    const blob = await this._blob();
    const text = await blob.text();
    return JSON.parse(text);
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    this._markBodyUsed("arrayBuffer");
    const blob = await this._blob();
    return blob.arrayBuffer();
  }

  async formData(): Promise<FormData> {
    this._markBodyUsed("formData");
    const blob = await this._blob();
    return parseFormData(blob, this._headers.get("content-type"));
  }

  get redirect() {
    return this.#redirect;
  }

  get referrerPolicy() {
    return this.#referrerPolicy;
  }

  get keepalive() {
    return this.#keepalive;
  }

  get signal() {
    return this.#signal;
  }

  get body() {
    return this._bodyStream;
  }

  clone() {
    const clonedHeaderPairs: [string, string][] = [];
    this._headers.forEach((headerValue, headerName) =>
      clonedHeaderPairs.push([headerName, headerValue]),
    );

    const [bodyStreamA, bodyStreamB] =
      this._bodyStream !== null ? this._bodyStream.tee() : [null, null];

    const clonedRequest = new Request(this._url, {
      method: this._method,
      headers: clonedHeaderPairs,
      redirect: this.#redirect,
      referrerPolicy: this.#referrerPolicy,
      keepalive: this.#keepalive,
    });
    clonedRequest._referrer = this._referrer;
    clonedRequest._bodyStream = bodyStreamB;
    this._bodyStream = bodyStreamA;
    return clonedRequest;
  }

  inspect() {
    const properties = {
      bodyUsed: this._bodyUsed,
      headers: this._headers,
      method: this._method,
      url: this._url,
    };
    return `Request ${inspect(properties)}`;
  }

  toJSON() {
    return {};
  }

  // ---------------------------------------------------------------
  // Begin unimplemented functions
  // ---------------------------------------------------------------

  get destination() {
    return throwNotImplementedMethodError("get destination", "Request");
  }

  get mode() {
    return throwNotImplementedMethodError("get mode", "Request");
  }

  get credentials() {
    return throwNotImplementedMethodError("get credentials", "Request");
  }

  get cache() {
    return throwNotImplementedMethodError("get cache", "Request");
  }

  get integrity() {
    return throwNotImplementedMethodError("get integrity", "Request");
  }

  get isReloadNavigation() {
    return throwNotImplementedMethodError("get isReloadNavigation", "Request");
  }

  get isHistoryNavigation() {
    return throwNotImplementedMethodError("get isHistoryNavigation", "Request");
  }

  get duplex() {
    return throwNotImplementedMethodError("get duplex", "Request");
  }
}

Object.defineProperty(Request.prototype, Symbol.toStringTag, {
  value: "Request",
  enumerable: false,
  writable: false,
  configurable: true,
});

// Stream in Rust -> AbortSignal in JS
function extractAbortSignal(signalId: string) {
  const abortController = new AbortController();
  const stream = extractStream(signalId);
  void stream
    .getReader()
    .read()
    .then(() => abortController.abort());
  return abortController.signal;
}

export const requestFromConvexJson = ({
  convexJson,
}: {
  convexJson: Record<string, any>;
}) => {
  const stream =
    convexJson.streamId === null ? null : extractStream(convexJson.streamId);
  const signal = extractAbortSignal(convexJson.signal);
  const request = new Request(convexJson.url, {
    headers: convexJson.headerPairs,
    body: stream,
    method: convexJson.method,
    signal,
  });
  return request;
};

// AbortSignal in JS -> stream in Rust
function constructAbortSignalStreamId(signal: AbortSignal): string {
  return constructStreamId(
    new ReadableStream({
      start(controller) {
        signal.addEventListener("abort", () => controller.close());
      },
    }),
  );
}

export const convexV8ObjectFromRequest = async (request: Request) => {
  const streamId = request.body ? constructStreamId(request.body) : null;
  let headerPairs = [...request.headers.entries()];
  // Per https://fetch.spec.whatwg.org/#http-network-or-cache-fetch:
  // If httpRequest's body is null and httpRequest's method is `POST` or `PUT`, then set contentLengthHeaderValue to `0`.
  const bodylessPostOrPut =
    request.body === null &&
    (request.method === "POST" || request.method === "PUT");
  const contentLength = bodylessPostOrPut ? 0 : request[_contentLength];
  if (bodylessPostOrPut) {
    headerPairs = headerPairs.filter(([name]) => name !== "content-length");
  }
  if (
    contentLength !== null &&
    (bodylessPostOrPut || !request.headers.has("content-length"))
  ) {
    headerPairs.push(["content-length", String(contentLength)]);
  }
  const signal = constructAbortSignalStreamId(request.signal);
  return {
    url: request.url,
    headerPairs,
    method: request.method,
    streamId,
    signal,
  };
};

export const setupRequest = (global: any) => {
  global.Request = Request;
};
