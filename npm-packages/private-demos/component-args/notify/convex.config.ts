import { defineComponent } from "convex/server";
import jobs from "../jobs/convex.config";
import { api } from "./_generated/api";

const component = defineComponent("notify");
component.use(jobs, { env: { ON_EVENT: api.lib.onJobEvent } });

export default component;
