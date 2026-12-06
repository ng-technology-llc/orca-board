import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJson } from "../src/parse-json.ts";

const MARKER_KEYWORD = ["STOP", "GAP"].join("");
const ALLOWED_PLACEHOLDER = `${MARKER_KEYWORD}(#工单号)`;
const WORD_PATTERN = new RegExp(
  `(?<![A-Za-z])${MARKER_KEYWORD}(?![A-Za-z])`,
  "gi",
);

/**
 * git ls-files -z 拆出的跟踪文件列表校验：非空相对路径，禁止绝对路径与 .. 越界。
 */
export const GitTrackedFilesSchema = z.array(
  z
    .string()
    .min(1)
    .refine(
      (filePath) =>
        !filePath.startsWith("/") && !filePath.split("/").includes(".."),
      "git 跟踪文件路径越界",
    ),
);

export const RepoSlugSchema = z.object({
  owner: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  repo: z.string().regex(/^[A-Za-z0-9_.-]+$/),
});

export type RepoSlug = z.infer<typeof RepoSlugSchema>;

export const AuthTokenSchema = z.string().trim().min(1);

/**
 * GitHub REST API GET /repos/{owner}/{repo}/issues/{issue_number} 响应结构。
 * GitHub 把 PR 也挂在 /issues/{number} 下，带 pull_request 字段的代表 PR 而非工单。
 */
export const GitHubIssueApiSchema = z.object({
  number: z.number().int().positive(),
  state: z.enum(["open", "closed"]),
  title: z.string(),
  pull_request: z.record(z.string(), z.unknown()).optional(),
});

const GitHubErrorBodySchema = z.object({
  message: z.string().min(1),
});

const RawCommandTextSchema = z.string().trim().min(1);

export interface StopgapMarker {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly issueNumber: number;
  readonly raw: string;
}

export interface StopgapViolation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface LineScanResult {
  readonly markers: readonly StopgapMarker[];
  readonly violations: readonly StopgapViolation[];
}

export type IssueLookupOutcome =
  | { readonly kind: "open"; readonly title: string }
  | { readonly kind: "closed"; readonly title: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "pull_request"; readonly title: string }
  | { readonly kind: "error"; readonly reason: string };

export interface StopgapCheckSource {
  readonly listTrackedFiles: () => Promise<readonly string[]>;
  readonly readTrackedFileText: (file: string) => Promise<string | null>;
  readonly resolveCredentialsAndRepo: () => Promise<{
    readonly repo: RepoSlug;
    readonly token: string;
  }>;
  readonly lookupIssue: (params: {
    readonly repo: RepoSlug;
    readonly token: string;
    readonly issueNumber: number;
  }) => Promise<IssueLookupOutcome>;
}

export interface StopgapCheckResult {
  readonly ok: boolean;
  readonly checkedFiles: number;
  readonly markerCount: number;
  readonly violations: readonly StopgapViolation[];
}

function formatUnknownError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  if (err === undefined) {
    return "未知错误";
  }
  return JSON.stringify(err);
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "ENOENT"
  );
}

/**
 * 按 CommonMark 行内代码配对规则找出单行内所有成对反引号区间；
 * 仅当成对单反引号精确包裹 `STOPGAP` 或 `STOPGAP(#工单号)` 时作为文档讲解放行。
 */
function findAllowedMentionRanges(
  line: string,
): ReadonlyArray<{ readonly start: number; readonly end: number }> {
  const ranges: Array<{ readonly start: number; readonly end: number }> = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let openEnd = i;
    while (openEnd < line.length && line[openEnd] === "`") {
      openEnd += 1;
    }
    const tickCount = openEnd - i;

    let searchPos = openEnd;
    let closeStart = -1;
    while (searchPos < line.length) {
      if (line[searchPos] !== "`") {
        searchPos += 1;
        continue;
      }
      let runEnd = searchPos;
      while (runEnd < line.length && line[runEnd] === "`") {
        runEnd += 1;
      }
      if (runEnd - searchPos === tickCount) {
        closeStart = searchPos;
        break;
      }
      searchPos = runEnd;
    }

    if (closeStart === -1) {
      i = openEnd;
      continue;
    }

    const content = line.slice(openEnd, closeStart);
    const fullEnd = closeStart + tickCount;
    if (
      tickCount === 1 &&
      (content === MARKER_KEYWORD || content === ALLOWED_PLACEHOLDER)
    ) {
      ranges.push({ start: i, end: fullEnd });
    }
    i = fullEnd;
  }
  return ranges;
}

function extractPreviewSnippet(line: string, startIndex: number): string {
  const tail = line.slice(startIndex);
  const snippetMatch =
    /^[A-Za-z]+\s*(?:\([^)\r\n]*\)?|#[A-Za-z0-9_-]+)?/.exec(tail);
  const raw = snippetMatch?.[0] ?? tail.slice(0, 24);
  return raw.length > 40 ? `${raw.slice(0, 40)}...` : raw;
}

/**
 * 扫描单行文本中的过渡做法记号与格式违规（同一行可包含多个记号，逐个独立判定）。
 */
export function scanLineForStopgaps(
  file: string,
  lineNumber: number,
  line: string,
): LineScanResult {
  const allowedRanges = findAllowedMentionRanges(line);
  const markers: StopgapMarker[] = [];
  const violations: StopgapViolation[] = [];

  for (const match of line.matchAll(WORD_PATTERN)) {
    const index = match.index;
    const keyword = match[0];
    const end = index + keyword.length;

    if (allowedRanges.some((r) => index >= r.start && end <= r.end)) {
      continue;
    }

    const rest = line.slice(end);
    if (keyword === MARKER_KEYWORD) {
      const issueMatch = /^\(#([1-9]\d*)\)/.exec(rest);
      const digits = issueMatch?.[1];
      if (issueMatch !== null && digits !== undefined) {
        const issueNumber = Number(digits);
        if (Number.isSafeInteger(issueNumber) && issueNumber > 0) {
          markers.push({
            file,
            line: lineNumber,
            column: index + 1,
            issueNumber,
            raw: `${keyword}${issueMatch[0]}`,
          });
          continue;
        }
      }
      const snippet = extractPreviewSnippet(line, index);
      violations.push({
        file,
        line: lineNumber,
        column: index + 1,
        message: `过渡做法记号 "${snippet}" 格式错误：出现 \`${MARKER_KEYWORD}\` 必须紧跟无空格与前导零的 (#正整数)，写成 \`${ALLOWED_PLACEHOLDER}\``,
      });
      continue;
    }

    if (/^\s*(?:\(|#\d)/.test(rest)) {
      const snippet = extractPreviewSnippet(line, index);
      violations.push({
        file,
        line: lineNumber,
        column: index + 1,
        message: `过渡做法记号 "${snippet}" 大小写或格式错误：关键字必须全大写，写成 \`${ALLOWED_PLACEHOLDER}\``,
      });
    }
  }

  return { markers, violations };
}

export function scanFileContent(file: string, content: string): LineScanResult {
  const lines = content.split(/\r?\n/);
  const markers: StopgapMarker[] = [];
  const violations: StopgapViolation[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (line === undefined) {
      continue;
    }
    const lineResult = scanLineForStopgaps(file, idx + 1, line);
    markers.push(...lineResult.markers);
    violations.push(...lineResult.violations);
  }

  return { markers, violations };
}

/**
 * 从 GITHUB_REPOSITORY（owner/repo）或 git remote URL 解析出 GitHub 仓库标识并经 Zod 校验。
 */
export function parseGitHubRepoSlug(rawInput: string): RepoSlug {
  const cleaned = RawCommandTextSchema.parse(rawInput);

  const shorthandMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(cleaned);
  if (shorthandMatch !== null) {
    const owner = shorthandMatch[1];
    const repo = shorthandMatch[2]?.replace(/\.git$/, "");
    return RepoSlugSchema.parse({ owner, repo });
  }

  const httpsOrSshUrlMatch =
    /^(?:https:\/\/|ssh:\/\/git@)github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(
      cleaned,
    );
  if (httpsOrSshUrlMatch !== null) {
    return RepoSlugSchema.parse({
      owner: httpsOrSshUrlMatch[1],
      repo: httpsOrSshUrlMatch[2],
    });
  }

  const scpLikeMatch = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/.exec(
    cleaned,
  );
  if (scpLikeMatch !== null) {
    return RepoSlugSchema.parse({
      owner: scpLikeMatch[1],
      repo: scpLikeMatch[2],
    });
  }

  throw new Error(`无法从 "${cleaned}" 解析出 GitHub 仓库 owner/repo`);
}

function tryExtractGitHubErrorMessage(rawBody: string): string | null {
  try {
    const parsed: unknown = JSON.parse(rawBody);
    const result = GitHubErrorBodySchema.safeParse(parsed);
    return result.success ? result.data.message : null;
  } catch {
    return null;
  }
}

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export async function fetchGitHubIssueStatus(params: {
  readonly repo: RepoSlug;
  readonly token: string;
  readonly issueNumber: number;
  readonly fetchImpl?: FetchLike;
}): Promise<IssueLookupOutcome> {
  const fetchFn = params.fetchImpl ?? fetch;
  const url = `https://api.github.com/repos/${encodeURIComponent(params.repo.owner)}/${encodeURIComponent(params.repo.repo)}/issues/${String(params.issueNumber)}`;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${params.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "orca-board-stopgap-check",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err: unknown) {
    return {
      kind: "error",
      reason: `网络请求失败：${formatUnknownError(err)}`,
    };
  }

  let rawBody: string;
  try {
    rawBody = await response.text();
  } catch (err: unknown) {
    return {
      kind: "error",
      reason: `读取 GitHub 响应失败：${formatUnknownError(err)}`,
    };
  }

  if (response.status === 404 || response.status === 410) {
    return { kind: "not_found" };
  }

  if (!response.ok) {
    const apiMessage = tryExtractGitHubErrorMessage(rawBody);
    const suffix = apiMessage !== null ? `（${apiMessage}）` : "";
    return {
      kind: "error",
      reason: `GitHub 接口返回 HTTP ${String(response.status)}${suffix}`,
    };
  }

  try {
    const parsed = parseJson(rawBody, GitHubIssueApiSchema);
    if (parsed.number !== params.issueNumber) {
      return {
        kind: "error",
        reason: `GitHub 返回的编号 #${String(parsed.number)} 与请求的 #${String(params.issueNumber)} 不一致`,
      };
    }
    if (parsed.pull_request !== undefined) {
      return { kind: "pull_request", title: parsed.title };
    }
    if (parsed.state === "closed") {
      return { kind: "closed", title: parsed.title };
    }
    return { kind: "open", title: parsed.title };
  } catch (err: unknown) {
    return {
      kind: "error",
      reason: `GitHub 响应数据校验失败：${formatUnknownError(err)}`,
    };
  }
}

export async function checkStopgaps(
  source: StopgapCheckSource,
): Promise<StopgapCheckResult> {
  const files = GitTrackedFilesSchema.parse(await source.listTrackedFiles());
  const markers: StopgapMarker[] = [];
  const violations: StopgapViolation[] = [];

  for (const file of files) {
    const content = await source.readTrackedFileText(file);
    if (content === null) {
      continue;
    }
    const scanned = scanFileContent(file, content);
    markers.push(...scanned.markers);
    violations.push(...scanned.violations);
  }

  if (markers.length > 0) {
    let credentials: { readonly repo: RepoSlug; readonly token: string };
    try {
      credentials = await source.resolveCredentialsAndRepo();
    } catch (err: unknown) {
      const reason = formatUnknownError(err);
      for (const marker of markers) {
        violations.push({
          file: marker.file,
          line: marker.line,
          column: marker.column,
          message: `无法向 GitHub 核对 ${marker.raw} 的工单状态：${reason}`,
        });
      }
      return {
        ok: false,
        checkedFiles: files.length,
        markerCount: markers.length,
        violations,
      };
    }

    const uniqueIssueNumbers = [
      ...new Set(markers.map((marker) => marker.issueNumber)),
    ];
    const outcomeMap = new Map<number, IssueLookupOutcome>();

    const entries = await Promise.all(
      uniqueIssueNumbers.map(async (issueNumber) => {
        const outcome = await source.lookupIssue({
          repo: credentials.repo,
          token: credentials.token,
          issueNumber,
        });
        return { issueNumber, outcome };
      }),
    );
    for (const entry of entries) {
      outcomeMap.set(entry.issueNumber, entry.outcome);
    }

    const repoLabel = `${credentials.repo.owner}/${credentials.repo.repo}`;
    for (const marker of markers) {
      const outcome = outcomeMap.get(marker.issueNumber) ?? {
        kind: "error",
        reason: "未获取到工单查询结果",
      };

      switch (outcome.kind) {
        case "open":
          break;
        case "not_found":
          violations.push({
            file: marker.file,
            line: marker.line,
            column: marker.column,
            message: `${marker.raw} 指向的工单 #${String(marker.issueNumber)} 在 ${repoLabel} 中不存在`,
          });
          break;
        case "pull_request":
          violations.push({
            file: marker.file,
            line: marker.line,
            column: marker.column,
            message: `${marker.raw} 指向的 #${String(marker.issueNumber)} 是 Pull Request（${outcome.title}）而非工单，请指向未关闭的工单`,
          });
          break;
        case "closed":
          violations.push({
            file: marker.file,
            line: marker.line,
            column: marker.column,
            message: `${marker.raw} 指向的工单 #${String(marker.issueNumber)} 已关闭（${outcome.title}），请拆除过渡做法并删掉记号`,
          });
          break;
        case "error":
          violations.push({
            file: marker.file,
            line: marker.line,
            column: marker.column,
            message: `无法向 GitHub 核对 ${marker.raw} 的工单状态：${outcome.reason}`,
          });
          break;
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedFiles: files.length,
    markerCount: markers.length,
    violations,
  };
}

function runCommandBuffer(
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<Buffer> {
  return new Promise<Buffer>((resolvePromise, rejectPromise) => {
    execFile(
      command,
      args,
      { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null) {
          const stderrText = new TextDecoder("utf-8", { fatal: false })
            .decode(stderr)
            .trim();
          rejectPromise(
            new Error(stderrText.length > 0 ? stderrText : error.message, {
              cause: error,
            }),
          );
          return;
        }
        resolvePromise(stdout);
      },
    );
  });
}

export function createDefaultSource(cwd: string): StopgapCheckSource {
  return {
    listTrackedFiles: async () => {
      const stdout = await runCommandBuffer("git", ["ls-files", "-z"], cwd);
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
      const rawPaths = decoded
        .split("\0")
        .filter((entry) => entry.length > 0);
      return GitTrackedFilesSchema.parse(rawPaths);
    },

    readTrackedFileText: async (file) => {
      const fullPath = join(cwd, file);
      let stats;
      try {
        stats = await lstat(fullPath);
      } catch (err: unknown) {
        if (isEnoentError(err)) {
          return null;
        }
        throw err;
      }
      if (!stats.isFile()) {
        return null;
      }
      const buffer = await readFile(fullPath);
      if (buffer.includes(0)) {
        return null;
      }
      return new TextDecoder("utf-8", { fatal: false }).decode(buffer);
    },

    resolveCredentialsAndRepo: async () => {
      const envRepo = process.env["GITHUB_REPOSITORY"]?.trim();
      let repo: RepoSlug;
      if (envRepo !== undefined && envRepo.length > 0) {
        repo = parseGitHubRepoSlug(envRepo);
      } else {
        const remoteOut = await runCommandBuffer(
          "git",
          ["remote", "get-url", "origin"],
          cwd,
        );
        const remoteText = new TextDecoder("utf-8", { fatal: true }).decode(
          remoteOut,
        );
        repo = parseGitHubRepoSlug(remoteText);
      }

      const envToken =
        process.env["GITHUB_TOKEN"]?.trim() ||
        process.env["GH_TOKEN"]?.trim();
      let token: string;
      if (envToken !== undefined && envToken.length > 0) {
        token = AuthTokenSchema.parse(envToken);
      } else {
        try {
          const ghOut = await runCommandBuffer("gh", ["auth", "token"], cwd);
          const ghText = new TextDecoder("utf-8", { fatal: true }).decode(
            ghOut,
          );
          token = AuthTokenSchema.parse(ghText);
        } catch (err: unknown) {
          throw new Error(
            `未设置 GITHUB_TOKEN / GH_TOKEN，且调用 gh auth token 获取登录凭证失败（${formatUnknownError(err)}）`,
            { cause: err },
          );
        }
      }

      return { repo, token };
    },

    lookupIssue: async ({ repo, token, issueNumber }) =>
      fetchGitHubIssueStatus({ repo, token, issueNumber }),
  };
}

export function formatViolationReport(
  violations: readonly StopgapViolation[],
): string {
  return violations
    .map(
      (v) =>
        `${v.file}:${String(v.line)}:${String(v.column)}: ${v.message}`,
    )
    .join("\n");
}

async function runCli(): Promise<void> {
  const result = await checkStopgaps(createDefaultSource(process.cwd()));
  if (!result.ok) {
    process.stderr.write(
      `过渡做法记号（\`${MARKER_KEYWORD}\`）检查未通过，共 ${String(result.violations.length)} 处问题：\n${formatViolationReport(result.violations)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `过渡做法记号（\`${MARKER_KEYWORD}\`）检查通过：已扫描 ${String(result.checkedFiles)} 个跟踪文件，核对 ${String(result.markerCount)} 处记号。\n`,
  );
}

const entryArg = process.argv[1];
if (
  entryArg !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryArg)
) {
  runCli().catch((err: unknown) => {
    process.stderr.write(
      `过渡做法记号（\`${MARKER_KEYWORD}\`）检查执行失败：${formatUnknownError(err)}\n`,
    );
    process.exitCode = 1;
  });
}
