import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { internal } from "./_generated/api";
import schema from "./schema";
import { type Advisory, fetchConvexAdvisories } from "./util/advisories";

export const refresh = internalAction({
  args: {},
  handler: async (ctx) => {
    // If this throws, the advisories from the last successful sync are kept,
    // and the cron run shows as failed.
    const advisories = await fetchConvexAdvisories();
    await ctx.runMutation(internal.securityAdvisories.save, { advisories });
  },
});

export const list = internalQuery({
  args: {},
  handler: async (ctx): Promise<Advisory[]> => {
    const documents = await ctx.db.query("securityAdvisories").collect();
    return documents.map(({ ghsaId, severity, vulnerableRange }) => ({
      ghsaId,
      severity,
      vulnerableRange,
    }));
  },
});

/** Replace the stored advisories with `advisories`, unless they're the same. */
export const save = internalMutation({
  args: { advisories: v.array(schema.tables.securityAdvisories.validator) },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("securityAdvisories").collect();
    if (
      sortedKeys(existing).join("\n") === sortedKeys(args.advisories).join("\n")
    ) {
      return;
    }
    for (const document of existing) {
      await ctx.db.delete("securityAdvisories", document._id);
    }
    for (const advisory of args.advisories) {
      await ctx.db.insert("securityAdvisories", advisory);
    }
  },
});

function sortedKeys(advisories: Advisory[]): string[] {
  return advisories
    .map(({ ghsaId, severity, vulnerableRange }) =>
      JSON.stringify([ghsaId, severity, vulnerableRange]),
    )
    .sort();
}
