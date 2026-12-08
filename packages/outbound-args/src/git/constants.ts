/**
 * Git global options that consume a separate value token (single source of truth
 * shared with bash shims and TypeScript parsers).
 */
export const GIT_GLOBAL_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source",
]);

/**
 * Git global options accepted in `--flag=<value>` form.
 */
export const GIT_GLOBAL_EQUALS_FLAGS: ReadonlySet<string> = new Set([
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source",
  "--exec-path",
  "--list-cmds",
]);

/**
 * Known boolean Git global options taking no argument.
 */
export const GIT_GLOBAL_BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  "-p",
  "--paginate",
  "-P",
  "--no-pager",
  "--bare",
  "--no-replace-objects",
  "--no-lazy-fetch",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-advice",
]);

/**
 * Git global options that print metadata/help and exit immediately without
 * running any subcommand.
 */
export const GIT_GLOBAL_EXIT_FLAGS: ReadonlySet<string> = new Set([
  "-v",
  "--version",
  "-h",
  "--help",
  "--html-path",
  "--man-path",
  "--info-path",
  "--exec-path",
]);

/**
 * Low-level remote-writing, transport-helper, or indirect-exec Git subcommands
 * that must never be passed straight through to real git.
 */
export const GIT_REMOTE_WRITE_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "send-pack",
  "http-push",
  "remote-http",
  "remote-https",
  "remote-ftp",
  "remote-ftps",
  "remote-ext",
  "remote-fd",
  "send-email",
  "imap-send",
  "request-pull",
  "lfs",
  "subtree",
  "for-each-repo",
  "svn",
  "p4",
  "cvsexportcommit",
  "receive-pack",
  "daemon",
  "http-backend",
  "shell",
  "instaweb",
  "web--browse",
]);

/**
 * Audited allowlist of built-in local/read/fetch Git commands.
 * Git never expands aliases for built-in commands, and none of these push
 * commits or objects to a remote repository.
 */
export const GIT_SAFE_PASSTHROUGH_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "add",
  "am",
  "annotate",
  "apply",
  "archive",
  "bisect",
  "blame",
  "branch",
  "bugreport",
  "bundle",
  "cat-file",
  "check-attr",
  "check-ignore",
  "check-mailmap",
  "check-ref-format",
  "checkout",
  "checkout-index",
  "cherry",
  "cherry-pick",
  "clean",
  "clone",
  "column",
  "commit",
  "commit-graph",
  "commit-tree",
  "config",
  "count-objects",
  "describe",
  "diagnose",
  "diff",
  "diff-files",
  "diff-index",
  "diff-tree",
  "fast-export",
  "fast-import",
  "fetch",
  "fetch-pack",
  "fmt-merge-msg",
  "for-each-ref",
  "format-patch",
  "fsck",
  "fsck-objects",
  "gc",
  "grep",
  "hash-object",
  "help",
  "index-pack",
  "init",
  "init-db",
  "interpret-trailers",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "mailinfo",
  "mailsplit",
  "maintenance",
  "merge",
  "merge-base",
  "merge-file",
  "merge-index",
  "merge-tree",
  "mktag",
  "mktree",
  "multi-pack-index",
  "mv",
  "name-rev",
  "notes",
  "pack-objects",
  "pack-redundant",
  "pack-refs",
  "patch-id",
  "prune",
  "prune-packed",
  "pull",
  "range-diff",
  "read-tree",
  "rebase",
  "reflog",
  "remote",
  "repack",
  "replace",
  "rerere",
  "reset",
  "restore",
  "rev-list",
  "rev-parse",
  "revert",
  "rm",
  "shortlog",
  "show",
  "show-branch",
  "show-index",
  "show-ref",
  "sparse-checkout",
  "stage",
  "stash",
  "status",
  "stripspace",
  "switch",
  "symbolic-ref",
  "tag",
  "unpack-file",
  "unpack-objects",
  "update-index",
  "update-ref",
  "update-server-info",
  "var",
  "verify-commit",
  "verify-pack",
  "verify-tag",
  "version",
  "whatchanged",
  "worktree",
  "write-tree",
]);

/**
 * Safe local `git submodule` sub-actions (explicitly excluding `foreach`, which
 * runs arbitrary commands with GIT_EXEC_PATH prepended to PATH).
 */
export const GIT_SAFE_SUBMODULE_ACTIONS: ReadonlySet<string> = new Set([
  "status",
  "init",
  "deinit",
  "update",
  "sync",
  "summary",
  "set-branch",
  "set-url",
  "absorbgitdirs",
]);

/**
 * `git push` options that consume the following token as a value.
 */
export const GIT_PUSH_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

export const SAFE_AI_PUSH_FLAGS: ReadonlySet<string> = new Set([
  "-u",
  "--set-upstream",
  "--porcelain",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "--progress",
  "--no-progress",
]);

export const DISALLOWED_AI_PUSH_LONG_FLAGS: ReadonlySet<string> = new Set([
  "--tags",
  "--all",
  "--branches",
  "--mirror",
  "--delete",
  "--prune",
  "--force",
  "--signed",
  "--follow-tags",
]);

export const PUSH_EQUALS_VALUE_PREFIXES = [
  "--push-option=",
  "--repo=",
  "--receive-pack=",
  "--exec=",
] as const;
