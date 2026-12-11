import type { GithubUnavailableReason } from "@orca-board/contract";
import { parseGithubRemote, type GithubCliAdapter } from "../adapters/github-cli.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import type { BoardService } from "./board-service.ts";
import { createCiService, type CiGithubRepo, type CiService } from "./ci-service.ts";

class GithubCliApiError extends Error {
  readonly reason: GithubUnavailableReason;

  constructor(reason: GithubUnavailableReason) {
    super(`GitHub CLI read failed: ${reason}`);
    this.name = "GithubCliApiError";
    this.reason = reason;
  }
}

export interface WiredCiServiceOptions {
  readonly boardService: BoardService;
  readonly projectResolver: ProjectResolverPort;
  readonly githubCliAdapter: GithubCliAdapter;
}

function deriveRemoteFromPath(path: string): string | null {
  const match = /^repos\/([^/?#]+)\/([^/?#]+)(?:[/?#]|$)/u.exec(path);
  if (match === null) return null;
  const owner = match[1];
  const repo = match[2];
  if (owner === undefined || repo === undefined) return null;
  return `github.com/${owner}/${repo}`;
}

async function listBoardGithubRepos(
  boardService: BoardService,
  projectResolver: ProjectResolverPort,
): Promise<readonly CiGithubRepo[]> {
  const { projects } = boardService.listAgents({ kind: "owner" });
  const remoteProjects = projects.filter((project) => project.kind === "remote_repo");
  const resolved = await Promise.all(
    remoteProjects.map(async (project): Promise<CiGithubRepo | null> => {
      const remote = await projectResolver.lookupRemoteRepo(project.id);
      if (remote === null) return null;
      const target = parseGithubRemote(remote);
      if (target === null) return null;
      return {
        projectId: project.id,
        projectName: project.name,
        owner: target.owner,
        repo: target.repo,
      };
    }),
  );
  return resolved.filter((item): item is CiGithubRepo => item !== null);
}

export function createWiredCiService(options: WiredCiServiceOptions): CiService {
  return createCiService({
    async ghApi(path: string, remote?: string): Promise<unknown> {
      const targetRemote = remote ?? deriveRemoteFromPath(path);
      if (targetRemote === null) {
        throw new GithubCliApiError("failed");
      }
      const result = await options.githubCliAdapter.readApi(targetRemote, path);
      if (!result.ok) {
        throw new GithubCliApiError(result.reason);
      }
      return result.data;
    },
    listGithubRepos: () =>
      listBoardGithubRepos(options.boardService, options.projectResolver),
  });
}
