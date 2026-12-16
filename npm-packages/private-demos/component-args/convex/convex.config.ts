import { defineApp } from "convex/server";
import jobs from "../jobs/convex.config";
import notify from "../notify/convex.config";
import { components, internal } from "./_generated/api";

const app = defineApp();
app.use(notify);
// @snippet start useJobs
// One of the app's own functions, including internal ones:
app.use(jobs, { env: { ON_EVENT: internal.jobs.onEvent } });
// A function that another installed component exports:
app.use(jobs, {
  name: "notifiedJobs",
  env: { ON_EVENT: components.notify.lib.onJobEvent },
});
// @snippet end useJobs

export default app;
