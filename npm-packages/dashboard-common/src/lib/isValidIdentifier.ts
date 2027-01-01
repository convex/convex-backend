// Reserved words, plus names that look like values when they're used as keys.
const RESERVED = new Set(
  (
    "abstract arguments await boolean break byte case catch char class const " +
    "continue debugger default delete do double else enum eval export extends " +
    "false final finally float for function goto if implements import in " +
    "instanceof int interface let long native new null package private " +
    "protected public return short static super switch synchronized this throw " +
    "throws transient true try typeof var void volatile while with yield " +
    "Infinity NaN undefined"
  ).split(" "),
);

// Field names are ASCII (see `validateObjectField` in `convex/values`), so other
// scripts don't need to be recognized.
export function isValidIdentifier(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name) && !RESERVED.has(name);
}
