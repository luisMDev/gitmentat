import type { Branch } from "../../shared/types.ts";
import { agentsOf } from "../agentModel.ts";
import { useGithubPane } from "../githubContext.ts";
import { AgentBadges } from "./AgentBadges.tsx";
import { GithubBadge } from "./GithubBadge.tsx";

/**
 * Where the per-branch layers render their badges.
 *
 * - Phase 3 (agents): AgentBadges, one token per coding agent on the branch
 *   (local by worktree, remote inferred from GitHub), from
 *   `branch.annotations.agents`. Drawn first: it is what the user scans for.
 * - Phase 2 (GitHub): GithubBadge, a compact PR + checks + reviews + comments
 *   summary from `branch.annotations.github`.
 *
 * Clicking either opens the pane's detail panel for the branch.
 * `placement` tells the badges where they are drawn: "label" is inline in a
 * commit's ref label (keep it to an icon or two), "row" is the branch list row
 * (room for a short summary).
 */
export function BranchAnnotationsSlot({ branch, placement, prFirst = false }: { branch: Branch; placement: "label" | "row"; /** The PR number is drawn at the start of the label (BranchPrNumber), not here. */ prFirst?: boolean }) {
  const { open } = useGithubPane();
  return (
    <>
      <AgentBadges agents={agentsOf(branch)} placement={placement} onOpen={() => open({ kind: "branch", key: branch.key, tab: "agents" })} />
      <GithubBadge branch={branch} placement={placement} hidePr={prFirst} />
    </>
  );
}
