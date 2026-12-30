export type ShortFunctionName = {
  /** The trailing module path segments kept: the module's file name, plus parent directories when needed to tell functions apart. */
  module: string;
  name: string;
  /** `/` for a default export, which `displayName` shows as its module path alone. */
  separator: ":" | "/";
};

function segments(displayName: string) {
  // HTTP actions, such as `GET /api/messages`, aren't module paths.
  if (displayName.includes(" ")) return [displayName];
  const separator = displayName.lastIndexOf(":");
  if (separator === -1) return displayName.split("/");
  return [
    ...displayName.slice(0, separator).split("/"),
    displayName.slice(separator + 1),
  ];
}

/**
 * A short name for each function that's still unique among `functions`: the
 * module's file name and the function name, with as many parent directories
 * as it takes to tell it apart. Functions in different components never
 * collide.
 */
export function shortFunctionNames(
  functions: { displayName: string; componentPath?: string }[],
): ShortFunctionName[] {
  const all = functions.map(({ displayName, componentPath }) => ({
    segments: segments(displayName),
    separator:
      displayName.includes(":") || displayName.includes(" ")
        ? (":" as const)
        : ("/" as const),
    componentPath: componentPath ?? "",
  }));
  const suffix = (s: string[], count: number) => s.slice(-count).join("/");
  return all.map(({ segments: own, separator, componentPath }, i) => {
    let count = Math.min(2, own.length);
    while (
      count < own.length &&
      all.some(
        (other, j) =>
          j !== i &&
          other.componentPath === componentPath &&
          other.separator === separator &&
          suffix(other.segments, count) === suffix(own, count),
      )
    ) {
      count++;
    }
    return {
      module: own.slice(-count, -1).join("/"),
      name: own[own.length - 1],
      separator,
    };
  });
}
