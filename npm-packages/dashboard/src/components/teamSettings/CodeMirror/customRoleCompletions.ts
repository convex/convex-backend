import {
  Completion,
  CompletionContext,
  CompletionResult,
  snippetCompletion,
} from "@codemirror/autocomplete";
import {
  actionsForResource,
  analyzeContext,
  EFFECT_SUGGESTIONS,
  RESOURCE_TEMPLATES,
  WILDCARD_DOC,
} from "../customRoleCompletions";

// Values are inserted bare inside an existing string, and quoted otherwise.
const quote = (value: string, insideString: boolean) =>
  insideString ? value : `"${value}"`;

function options(
  kind: string,
  insideString: boolean,
  siblingResource: string | null,
): Completion[] {
  switch (kind) {
    case "effect":
      return EFFECT_SUGGESTIONS.map(({ value, doc }) => ({
        label: quote(value, insideString),
        type: "enum",
        info: doc,
      }));
    case "resource":
      return RESOURCE_TEMPLATES.map((tpl, i) => ({
        label: quote(tpl.insertText, insideString),
        displayLabel: tpl.label,
        detail: tpl.detail,
        info: tpl.documentation,
        type: "constant",
        boost: -i,
      }));
    case "actions-item":
      return actionsForResource(siblingResource).map((action, i) => ({
        label: quote(action, insideString),
        displayLabel: action,
        type: "enum",
        boost: -i,
      }));
    case "actions-value":
      return insideString
        ? [
            {
              label: "*",
              detail: "All actions for this resource",
              info: WILDCARD_DOC,
              type: "keyword",
            },
          ]
        : [
            {
              label: '"*"',
              detail: "All actions for this resource",
              info: WILDCARD_DOC,
              type: "keyword",
              boost: 1,
            },
            snippetCompletion('[\n\t"${}"\n]', {
              label: "[…]",
              detail: "Specific actions",
              info: "Pick specific actions. The list will autocomplete based on the statement's resource.",
              type: "text",
            }),
          ];
    default:
      return [];
  }
}

export function customRoleCompletionSource(
  context: CompletionContext,
): CompletionResult | null {
  const ctx = analyzeContext(context.state.doc.toString(), context.pos);
  if (ctx.kind === "none") {
    return null;
  }
  const siblingResource = "siblingResource" in ctx ? ctx.siblingResource : null;
  if ("replace" in ctx) {
    return {
      from: ctx.replace.start,
      to: ctx.replace.end,
      options: options(ctx.kind, true, siblingResource),
      filter: true,
    };
  }
  return {
    from: ctx.insertAt,
    options: options(ctx.kind.replace(/-empty$/, ""), false, siblingResource),
  };
}
