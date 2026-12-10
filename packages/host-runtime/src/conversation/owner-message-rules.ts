const CLAUDE_LOCAL_COMMAND_BLOCK_RE =
  /^\s*<(local-command-[a-z0-9-]+|command-name|command-message|command-args)\b[^>]*>[\s\S]*<\/\1>\s*$/iu;
const CLAUDE_LOCAL_COMMAND_MULTI_BLOCK_RE =
  /^(?:\s*<(local-command-[a-z0-9-]+|command-name|command-message|command-args)\b[^>]*>[\s\S]*?<\/\1>\s*)+$/iu;
const CLAUDE_SYSTEM_REMINDER_RE =
  /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/giu;

const AGY_USER_REQUEST_TAG_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/iu;
const AGY_STRIPPED_SYSTEM_TAGS_RE =
  /<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE)[^>]*>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE)>/giu;

function isClaudeLocalCommandWrapper(text: string): boolean {
  return (
    CLAUDE_LOCAL_COMMAND_BLOCK_RE.test(text) ||
    CLAUDE_LOCAL_COMMAND_MULTI_BLOCK_RE.test(text)
  );
}

function stripClaudeSystemReminders(text: string): string {
  return text.replace(CLAUDE_SYSTEM_REMINDER_RE, "").trim();
}

/**
 * Strips Claude Code local-command wrappers and `<system-reminder>` blocks from
 * a single user text fragment. Returns `null` when no owner-authored text remains.
 */
export function cleanClaudeOwnerText(rawText: string): string | null {
  if (isClaudeLocalCommandWrapper(rawText)) {
    return null;
  }
  const cleaned = stripClaudeSystemReminders(rawText);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Unwraps `<USER_REQUEST>` or strips injected system metadata tags from an agy
 * `USER_INPUT` step content string.
 */
export function stripAgyUserWrappers(rawContent: string): string {
  const match = AGY_USER_REQUEST_TAG_RE.exec(rawContent);
  if (match?.[1] !== undefined) {
    return match[1].trim();
  }
  return rawContent.replace(AGY_STRIPPED_SYSTEM_TAGS_RE, "").trim();
}
