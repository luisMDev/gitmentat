import { createContext, useContext } from "react";
import type { GithubRepoStatus } from "../shared/types.ts";

/**
 * Opens the detail panel of a pane: one branch (agents + GitHub), the open
 * PRs with no branch here, or every agent of the repo.
 */
export type GithubDetailTarget =
  | { kind: "branch"; key: string; /** Tab to open first; defaults to the one that needs attention. */ tab?: "agents" | "pr" | "checks" }
  | { kind: "unmatched" }
  | { kind: "agents" };

export interface GithubPaneContext {
  status: GithubRepoStatus | null;
  open(target: GithubDetailTarget): void;
}

export const GithubContext = createContext<GithubPaneContext>({ status: null, open: () => {} });

export function useGithubPane(): GithubPaneContext {
  return useContext(GithubContext);
}
