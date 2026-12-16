import { v } from "convex/values";
import { mutation } from "./_generated/server";

export const onJobEvent = mutation({
  args: { jobId: v.string() },
  returns: v.null(),
  handler: async () => {
    // ...
    return null;
  },
});
