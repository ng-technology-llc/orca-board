import { expect, it } from "vitest";
import {
  evaluateGitHubActionsPolicies,
  fetchRepositoryActionsPolicies,
  matchesWorkflowPathCondition,
  type GitHubActionsPolicy,
} from "./github-policy.ts";
import {
  ALLOWED_PULL_REQUEST_TARGET_WORKFLOWS,
  collectPullRequestTargetWorkflows,
  evaluateWorkflowFilePolicies,
  extractWorkflowTriggerEvents,
} from "./policy.ts";

const VALID_PR_POLICY_GUARD_YAML = `name: pr-policy-guard
on:
  pull_request_target:
    types: [opened, synchronize, reopened, edited]
permissions:
  contents: read
  issues: read
  pull-requests: read
jobs:
  guard:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
`;

function createEventPolicy(params: {
  readonly id: number;
  readonly name: string;
  readonly enforcement: "active" | "evaluate" | "disabled";
  readonly include: readonly string[];
  readonly exclude?: readonly string[];
  readonly allowedEvents: readonly string[];
}): GitHubActionsPolicy {
  return {
    id: params.id,
    name: params.name,
    enforcement: params.enforcement,
    conditions: {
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

  const emptyPoliciesViolations = evaluateGitHubActionsPolicies({
    requiredPullRequestTargetWorkflows: required,
    policies: [],
  });
  expect(emptyPoliciesViolations).toHaveLength(1);
  expect(emptyPoliciesViolations[0]?.rule).toBe(
    "github-actions-policy-pull-request-target",
  );
  expect(emptyPoliciesViolations[0]?.message).toContain("startup_failure");

  const evaluateOnlyPolicy = createEventPolicy({
    id: 1,
    name: "allow-guard-eval",
    enforcement: "evaluate",
    include: [".github/workflows/pr-policy-guard.yml"],
    allowedEvents: ["pull_request_target"],
  });
  expect(
    evaluateGitHubActionsPolicies({
      requiredPullRequestTargetWorkflows: required,
      policies: [evaluateOnlyPolicy],
    }),
  ).toHaveLength(1);

  const activeScopedPolicy = createEventPolicy({
    id: 2,
    name: "allow-pr-policy-guard",
    enforcement: "active",
    include: [".github/workflows/pr-policy-guard.yml"],
    allowedEvents: ["pull_request_target"],
  });
  expect(
    evaluateGitHubActionsPolicies({
      requiredPullRequestTargetWorkflows: required,
      policies: [activeScopedPolicy],
    }),
  ).toEqual([]);
});

it("策略路径匹配与多策略叠加：被 exclude 排除、路径未命中或被另一条 active 策略收窄时均拦下", () => {
  const excludedPolicy = createEventPolicy({
    id: 10,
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
  expect(
    matchesWorkflowPathCondition(".github/workflows/ci.yml", excludedPolicy),
  ).toBe(true);

  const allowGuard = createEventPolicy({
    id: 11,
    name: "allow-guard",
    enforcement: "active",
    include: [".github/workflows/pr-policy-guard.yml"],
    allowedEvents: ["pull_request_target"],
  });
  const globalRestrict = createEventPolicy({
    id: 12,
    name: "block-prt-globally",
    enforcement: "active",
    include: ["~ALL"],
    allowedEvents: ["push", "pull_request"],
  });

  const violations = evaluateGitHubActionsPolicies({
    requiredPullRequestTargetWorkflows: [".github/workflows/pr-policy-guard.yml"],
    policies: [allowGuard, globalRestrict],
  });
  expect(violations).toHaveLength(1);
  expect(violations[0]?.message).toContain("block-prt-globally");
});

it("工作流静态策略守卫：放行登记的只读 pr-policy-guard，拦下未登记 pull_request_target、写权限、PR 检出与缺顶层 permissions", () => {
  expect(ALLOWED_PULL_REQUEST_TARGET_WORKFLOWS.has(".github/workflows/pr-policy-guard.yml")).toBe(
    true,
  );
  expect(
    evaluateWorkflowFilePolicies({
      path: ".github/workflows/pr-policy-guard.yml",
      content: VALID_PR_POLICY_GUARD_YAML,
    }),
  ).toEqual([]);

  const unregisteredViolations = evaluateWorkflowFilePolicies({
    path: ".github/workflows/extra-guard.yml",
    content: VALID_PR_POLICY_GUARD_YAML,
  });
  expect(unregisteredViolations.map((v) => v.rule)).toContain(
    "pull-request-target-registration",
  );

  const unsafePrTargetYaml = `name: bad-guard
on: [pull_request_target]
permissions:
  contents: read
  pull-requests: write
jobs:
  guard:
    permissions:
      issues: write
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          ref: \${{ github.event.pull_request.head.sha }}
`;
  const unsafeViolations = evaluateWorkflowFilePolicies({
    path: ".github/workflows/pr-policy-guard.yml",
    content: unsafePrTargetYaml,
  });
  const rules = unsafeViolations.map((v) => v.rule);
  expect(rules.filter((r) => r === "pull-request-target-readonly-permissions")).toHaveLength(2);
  expect(rules).toContain("pull-request-target-no-pr-checkout");

  const missingPermViolations = evaluateWorkflowFilePolicies({
    path: ".github/workflows/ci.yml",
    content: "name: ci\non: push\njobs:\n  test:\n    runs-on: ubuntu-24.04\n",
  });
  expect(missingPermViolations.map((v) => v.rule)).toContain(
    "explicit-top-level-permissions",
  );
});

it("触发器提取兼容字符串、数组与映射三种写法，并能识别所有 pull_request_target 工作流", () => {
  expect(extractWorkflowTriggerEvents({ on: "push" })).toEqual(["push"]);
  expect(extractWorkflowTriggerEvents({ on: ["pull_request_target", "push"] })).toEqual([
    "pull_request_target",
    "push",
  ]);
  expect(
    collectPullRequestTargetWorkflows([
      {
        path: ".github/workflows/ci.yml",
        content: "name: ci\non:\n  push:\n  pull_request:\n",
      },
      {
        path: ".github/workflows/pr-policy-guard.yml",
        content: VALID_PR_POLICY_GUARD_YAML,
      },
    ]),
  ).toEqual([".github/workflows/pr-policy-guard.yml"]);
});

it("fetchRepositoryActionsPolicies 在列表接口仅返回摘要时自动拉取策略详情并还原 conditions 与 rules", async () => {
  const requestedUrls: string[] = [];
  const fetchImpl = (input: string): Promise<Response> => {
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
    if (input === "https://api.github.com/repos/org/repo/actions/policies/25342") {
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
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };

  const policies = await fetchRepositoryActionsPolicies({
    repo: { owner: "org", repo: "repo" },
    token: "test-token",
    fetchImpl,
  });
  expect(requestedUrls).toEqual([
    "https://api.github.com/repos/org/repo/actions/policies?per_page=100&page=1",
    "https://api.github.com/repos/org/repo/actions/policies/25342",
  ]);
  expect(
    evaluateGitHubActionsPolicies({
      requiredPullRequestTargetWorkflows: [".github/workflows/pr-policy-guard.yml"],
      policies,
    }),
  ).toEqual([]);
});
