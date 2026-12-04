import { withAuthenticatedPage } from "lib/withAuthenticatedPage";
import { ClaimAgent } from "components/agents/ClaimAgent";

export { getServerSideProps } from "lib/ssr";

export default withAuthenticatedPage(ClaimAgent);
