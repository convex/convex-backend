import { TeamSettingsLayout } from "layouts/TeamSettingsLayout";
import { withAuthenticatedPage } from "lib/withAuthenticatedPage";
import { TeamAgents } from "components/agents/TeamAgents";

export { getServerSideProps } from "lib/ssr";

function Agents() {
  return (
    <TeamSettingsLayout page="agents" Component={TeamAgents} title="Agents" />
  );
}

export default withAuthenticatedPage(Agents);
