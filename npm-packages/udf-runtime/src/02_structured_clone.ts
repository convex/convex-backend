import { performOp } from "udf-syscall-ffi";

/**
 * Converts `options` as WebIDL's `StructuredSerializeOptions`
 * (`{ sequence<object> transfer = [] }`) and returns the transfer list.
 */
function transferList(options: unknown): object[] {
  if (options === undefined || options === null) {
    return [];
  }
  if (typeof options !== "object" && typeof options !== "function") {
    throw new TypeError(
      "Failed to execute 'structuredClone': The provided value is not of type 'StructuredSerializeOptions'.",
    );
  }
  const transfer = (options as { transfer?: unknown }).transfer;
  if (transfer === undefined) {
    return [];
  }
  const iteratorMethod =
    transfer !== null &&
    (typeof transfer === "object" || typeof transfer === "function")
      ? (transfer as any)[Symbol.iterator]
      : undefined;
  if (typeof iteratorMethod !== "function") {
    throw new TypeError(
      "Failed to execute 'structuredClone': The provided value cannot be converted to a sequence.",
    );
  }
  const list: object[] = [];
  // `Reflect.apply` rather than `.call`, so a method with its own `call`
  // property can't change what the iterator yields.
  const iterable = {
    [Symbol.iterator]: (): Iterator<unknown> =>
      Reflect.apply(iteratorMethod, transfer, []),
  };
  for (const item of iterable) {
    if (
      item === null ||
      (typeof item !== "object" && typeof item !== "function")
    ) {
      throw new TypeError(
        "Failed to execute 'structuredClone': Iterator value is not an object.",
      );
    }
    list.push(item);
  }
  return list;
}

function structuredClone(value: any, options?: StructuredSerializeOptions) {
  // Calls that pass options with an empty (or absent) transfer list are
  // ordinary clones, and common in libraries that forward an options bag.
  if (transferList(options).length > 0) {
    // Every way the HTML spec rejects a transfer list is a `DataCloneError`,
    // so code that falls back when transferring fails keeps working.
    throw new DOMException(
      "structuredClone with transfer not supported",
      "DataCloneError",
    );
  }
  return performOp("structuredClone", value);
}

export const setupStructuredClone = (global: any) => {
  global.structuredClone = structuredClone;
};
