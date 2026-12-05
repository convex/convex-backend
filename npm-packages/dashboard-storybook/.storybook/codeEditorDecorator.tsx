import React, { ReactNode } from "react";
import type { DecoratorFunction } from "storybook/internal/types";
import { ReactRenderer } from "@storybook/nextjs";
import { CodeMirrorEnabledContext } from "../../dashboard-common/src/elements/CodeMirror/flag";

// Mirrors the `codemirror-editors` LaunchDarkly flag so stories can render
// either editor implementation, from the toolbar or a story's `globals`.
export const codeEditorDecorator: DecoratorFunction<ReactRenderer> = (
  storyFn,
  context,
) => (
  <CodeMirrorEnabledContext.Provider
    value={context.globals.codeEditor === "codemirror"}
  >
    {storyFn() as ReactNode}
  </CodeMirrorEnabledContext.Provider>
);
