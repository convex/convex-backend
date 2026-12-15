import { lazy, Suspense } from "react";
import type { CodeLanguage } from "./CodeMirror/language";

// The CodeMirror editors are loaded on first render so that CodeMirror, about
// 180 kB gzipped, stays out of the `_app` chunk every page loads.
const CodeMirrorReadonlyCode = lazy(() =>
  import("./CodeMirror/ReadonlyCode").then((module) => ({
    default: module.ReadonlyCode,
  })),
);
const CodeMirrorReadonlyCodeDiff = lazy(() =>
  import("./CodeMirror/ReadonlyCode").then((module) => ({
    default: module.ReadonlyCodeDiff,
  })),
);

// The editor will have a height of 100% and will scroll.
type ParentHeight = {
  type: "parent";
};

// The editor will always have it's height set to the height of the content.
// You can consider setting this to `false` if you are experiencing issues with
// the editor growing infinitely in height in your layout.
type ContentHeight = {
  type: "content";
  // The editor's height will not exceed this value if it's defined. If the
  // content's length is greater than this height, then the editor's height will
  // be capped at this value and will scroll. If the content's height is less
  // than this value, then the editor will shrink to match the content height.
  maxHeightRem?: number;
};

export type HighlightLines = {
  startLineNumber: number;
  endLineNumber: number;
};

export type ReadonlyCodeProps = {
  code: string;
  language?: CodeLanguage;
  highlightLines?: HighlightLines;
  path: string;
  height?: ParentHeight | ContentHeight;
  disableLineNumbers?: boolean;
};

export function ReadonlyCode(props: ReadonlyCodeProps) {
  return (
    <Suspense fallback={null}>
      <CodeMirrorReadonlyCode {...props} />
    </Suspense>
  );
}

export type ReadonlyCodeDiffProps = {
  originalCode: string;
  modifiedCode: string;
  language?: CodeLanguage;
  path: string;
  height?: ParentHeight | ContentHeight;
};

export function ReadonlyCodeDiff(props: ReadonlyCodeDiffProps) {
  return (
    <Suspense fallback={null}>
      <CodeMirrorReadonlyCodeDiff {...props} />
    </Suspense>
  );
}
