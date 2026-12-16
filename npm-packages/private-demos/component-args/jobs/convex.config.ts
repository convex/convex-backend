import { defineComponent } from "convex/server";
import { v } from "convex/values";

// @snippet start env
const component = defineComponent("jobs", {
  env: {
    ON_EVENT: v.function({
      fnType: "mutation",
      args: { jobId: v.string() },
      returns: v.null(),
    }),
  },
});
// @snippet end env

export default component;
