import { expect, it } from "vitest";
import {
  evaluateGitHubActionsPolicies,
  fetchRepositoryActionsPolicies,
  matchesWorkflowPathCondition,
  type GitHubActionsPolicy,
} from "./github-policy.ts";

function createEventPolicy(params: {
  readonly id: number;
  readonly name: string;
  readonly enforcement: "active" | "evaluate" | "disabled";
  readonly include: readonly string[];
  readonly exclude?: readonly string[];
  readonly allowedEvents: readonly string[];
  readonly extraConditions?: Readonly<Record<string, unknown>>;
}): GitHubActionsPolicy {
  return {
    id: params.id,
    name: params.name,
    enforcement: params.enforcement,
    conditions: {
      ...(params.extraConditions ?? {}),
      workflow_path: {
        include: [...params.include],
        exclude: [...(params.exclude ?? [])],
      },
    },
    rules: [
      {
        type: "restrict_action_events",
        parameters: { allowed_events: [...params.allowedEvents] },
      },
    ],
  };
}

it("复现 #91 根因：公开仓库缺少 active Actions event policy 时拦下 pull_request_target，配置精确放行策略后通过", () => {
  const required = [".github/workflows/pr-policy-guard.yml"];

  const emptyViolations = evaluateGitHubActionsPolicies({
    requiredPullRequestTargetWorkflows: required,
    policies: [],
  });
  expect(emptyViolations).toHaveLength(1);
  expect(emptyViolations[0]?.rule).toBe("github-actions-policy-pull-request-target");
  expect(emptyViolations[0]?.message).toContain("startup_failure");

  const evalOnly = createEventPolicy({
    id: 1,
    name: "allow-guard-eval",
    enforcement: "evaluate",
    include: [".github/workflows/pr-policy-guard.yml"],
    allowedEvents: ["pull_request_target"],
  });
  expect(
    evaluateGitHubActionsPolicies({
      requiredPullRequestTargetWorkflows: required,
      policies: [evalOnly],
    }),
  ).toHaveLength(1);

  const activePolicy = createEventPolicy({
    id: 2,
    name: "allow-pr-policy-guard",
    enforcement: "active",
    include: [".github/workflows/pr-policy-guard.yml"],
    allowedEvents: ["pull_request_target"],
  });
  expect(
    evaluateGitHubActionsPolicies({
      requiredPullRequestTargetWorkflows: required,
      policies: [activePolicy],
    }),
  ).toEqual([]);
});

it("**/ glob 零层子目录匹配与多策略叠加阻断：.github/workflows/**/*.yml 必须命中顶层工作流", () => {
  const doubleStarBlock = createEventPolicy({
    id: 10,
    name: "block-with-doublestar",
    enforcement: "active",
    include: [".github/workflows/**/*.yml"],
    allowedEvents: ["push", "pull_request"],
  });
  expect(
    matchesWorkflowPathCondition(
      ".github/workflows/pr-policy-guard.yml",
      doubleStarBlock,
    ),
  ).toBe(true);
  expect(
    matchesWorkflowPathCondition(
      ".github/workflows/nested/sub/guard.yml",
      doubleStarBlock,
    ),
  ).toBe(true);
  expect(
    matchesWorkflowPathCondition(".github/other/guard.yml", doubleStarBlock),
  ).toBe(false);

  const allowGuard = createEventPolicy({
    id: 11,
    name: "allow-guard",
    enforcement: "active",
    include: [".github/workflows/pr-policy-guard.yml"],
    allowedEvents: ["pull_request_target"],
  });
  const violations = evaluateGitHubActionsPolicies({
    requiredPullRequestTargetWorkflows: [".github/workflows/pr-policy-guard.yml"],
    policies: [allowGuard, doubleStarBlock],
  });
  expect(violations).toHaveLength(1);
  expect(violations[0]?.message).toContain("block-with-doublestar");
});

it("策略带 exclude 排除或带未知额外 conditions（如 ref_name）时按 fail-closed 拦截", () => {
  const excludedPolicy = createEventPolicy({
    id: 20,
    name: "excluded-guard",
    enforcement: "active",
    include: [".github/workflows/*.yml"],
    exclude: [".github/workflows/pr-policy-guard.yml"],
    allowedEvents: ["pull_request_target"],
  });
  expect(
    matchesWorkflowPathCondition(
      ".github/workflows/pr-policy-guard.yml",
      excludedPolicy,
    ),
  ).toBe(false);

  const refRestrictedAllow = createEventPolicy({
    id: 21,
    name: "allow-non-main-only",
    enforcement: "active",
    include: [".github/workflows/pr-policy-guard.yml"],
    allowedEvents: ["pull_request_target"],
    extraConditions: {
      ref_name: { include: ["refs/heads/release/*"], exclude: ["~DEFAULT_BRANCH"] },
    },
  });
  const violations = evaluateGitHubActionsPolicies({
    requiredPullRequestTargetWorkflows: [".github/workflows/pr-policy-guard.yml"],
    policies: [refRestrictedAllow],
  });
  expect(violations).toHaveLength(1);
  expect(violations[0]?.rule).toBe("github-actions-policy-pull-request-target");
});

it("fetchRepositoryActionsPolicies 在列表接口仅返回摘要时自动拉取详情并还原 conditions 与 rules", async () => {
  const requestedUrls: string[] = [];
  const fetchSummaryAndDetail = (input: string): Promise<Response> => {
    requestedUrls.push(input);
    if (input.includes("/actions/policies?")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            total_count: 1,
            policies: [
              {
                id: 25342,
                name: "allow-pr-policy-guard",
                enforcement: "active",
                _links: {
                  self: {
                    href: "https://api.github.com/repos/org/repo/actions/policies/25342",
                  },
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(
      new Response(
        JSON.stringify(
          createEventPolicy({
            id: 25342,
            name: "allow-pr-policy-guard",
            enforcement: "active",
            include: [".github/workflows/pr-policy-guard.yml"],
            allowedEvents: ["pull_request_target"],
          }),
        ),
        { status: 200 },
      ),
    );
  };

  const policies = await fetchRepositoryActionsPolicies({
    repo: { owner: "org", repo: "repo" },
    token: "test-token",
    fetchImpl: fetchSummaryAndDetail,
  });
  expect(requestedUrls).toHaveLength(2);
  expect(
    evaluateGitHubActionsPolicies({
      requiredPullRequestTargetWorkflows: [".github/workflows/pr-policy-guard.yml"],
      policies,
    }),
  ).toEqual([]);
});

it("fetchRepositoryActionsPolicies 在 HTTP 403/500 与 total_count 分页截断时一律报错", async () => {
  await expect(
    fetchRepositoryActionsPolicies({
      repo: { owner: "org", repo: "repo" },
      token: "test-token",
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 }),
        ),
    }),
  ).rejects.toThrow(/HTTP 403/u);

  await expect(
    fetchRepositoryActionsPolicies({
      repo: { owner: "org", repo: "repo" },
      token: "test-token",
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({ message: "Server Error" }), { status: 500 }),
        ),
    }),
  ).rejects.toThrow(/HTTP 500/u);

  await expect(
    fetchRepositoryActionsPolicies({
      repo: { owner: "org", repo: "repo" },
      token: "test-token",
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ total_count: 5, policies: [] }),
            { status: 200 },
          ),
        ),
    }),
  ).rejects.toThrow(/截断|total_count|仅返回/u);
});
