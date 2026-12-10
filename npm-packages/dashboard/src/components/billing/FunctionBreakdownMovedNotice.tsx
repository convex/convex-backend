import { FunctionIcon } from "@common/elements/icons";
import { useGlobalLocalStorage } from "@common/lib/useGlobalLocalStorage";
import { Link } from "@ui/Link";
import { useRouter } from "next/router";
import { useFeedbackFormOpen, usageFeedback } from "elements/FeedbackForm";
import type { UsageSectionId } from "./TeamUsage";

const LINKS: {
  section: UsageSectionId;
  title: string;
  viewModeKey: string;
}[] = [
  {
    section: "functionCalls",
    title: "Function calls",
    viewModeKey: "usageViewMode_businessFunctionCalls",
  },
  {
    section: "databaseIO",
    title: "Database I/O",
    viewModeKey: "usageViewMode_businessDatabaseIO",
  },
  {
    section: "searchQueries",
    title: "Search queries",
    viewModeKey: "usageViewMode_businessSearchQueries",
  },
  {
    section: "dataEgress",
    title: "Data egress",
    viewModeKey: "usageViewMode_businessDataEgress",
  },
  {
    section: "aiGatewayCost",
    title: "AI Gateway",
    viewModeKey: "usageViewMode_aiGateway",
  },
];

export function FunctionBreakdownMovedNotice({
  isBusinessPlan,
}: {
  isBusinessPlan: boolean;
}) {
  const [, setFeedbackOpen] = useFeedbackFormOpen();
  const links = [
    LINKS[0],
    {
      section: isBusinessPlan ? "compute" : "actionCompute",
      title: isBusinessPlan ? "Compute" : "Action compute",
      viewModeKey: "usageViewMode_businessCompute",
    } as const,
    ...LINKS.slice(1),
  ];
  return (
    <div className="flex h-56 animate-fadeInFromLoading flex-col items-center justify-center gap-1 p-2 text-center">
      <FunctionIcon className="size-6 text-content-tertiary" />
      <h4 className="mt-1">Breakdown by function has moved</h4>
      <p className="max-w-prose text-sm text-balance text-content-secondary">
        Click on the metrics above to drill down into their usage. Those pages
        now offer a <span className="font-semibold">Group by: Function</span>{" "}
        option to see usage by function.
      </p>
      <p className="max-w-prose text-sm text-balance text-content-secondary">
        We think you’ll like this new experience more, but{" "}
        <Link
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setFeedbackOpen(usageFeedback);
          }}
        >
          let us know
        </Link>{" "}
        if something’s missing.
      </p>
      <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-sm">
        {links.map((link) => (
          <FunctionViewLink key={link.section} {...link} />
        ))}
      </div>
    </div>
  );
}

function FunctionViewLink({
  section,
  title,
  viewModeKey,
}: {
  section: UsageSectionId;
  title: string;
  viewModeKey: string;
}) {
  const router = useRouter();
  const [, setViewMode] = useGlobalLocalStorage<string>(viewModeKey, "byType");
  const { section: _section, tab: _tab, ...restQuery } = router.query;
  return (
    <Link
      href={{ pathname: router.pathname, query: { ...restQuery, section } }}
      onClick={() => setViewMode("byFunction")}
    >
      {title}
    </Link>
  );
}
