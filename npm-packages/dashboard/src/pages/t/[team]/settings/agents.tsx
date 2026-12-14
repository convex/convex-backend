import { TeamSettingsLayout } from "layouts/TeamSettingsLayout";
import { withAuthenticatedPage } from "lib/withAuthenticatedPage";
import { TeamAgents } from "components/agents/TeamAgents";

export { getServerSideProps } from "lib/ssr";

export function TeamAgentsPage() {
  return (
    <TeamSettingsLayout page="agents" Component={TeamAgents} title="Agents" />
  );
}

export default withAuthenticatedPage(TeamAgentsPage);
