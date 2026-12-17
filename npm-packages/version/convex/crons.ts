import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
  "update NPM rules",
  {
    hours: 1,
  },
  internal.npm.refresh,
);

crons.interval(
  "update local backend version",
  {
    hours: 1,
  },
  internal.localBackend.refresh,
);

crons.interval(
  "update security advisories",
  {
    hours: 1,
  },
  internal.securityAdvisories.refresh,
);

export default crons;
