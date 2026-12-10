const CLAUDE_LOCAL_COMMAND_BLOCK_RE =
  /^\s*<(local-command-[a-z0-9-]+|command-name|command-message|command-args)\b[^>]*>[\s\S]*<\/\1>\s*$/iu;
const CLAUDE_LOCAL_COMMAND_MULTI_BLOCK_RE =
  /^(?:\s*<(local-command-[a-z0-9-]+|command-name|command-message|command-args)\b[^>]*>[\s\S]*?<\/\1>\s*)+$/iu;
const CLAUDE_SYSTEM_REMINDER_RE =
  /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/giu;

const AGY_USER_REQUEST_TAG_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/iu;
const AGY_STRIPPED_SYSTEM_TAGS_RE =
  /<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE)[^>]*>[\s\S]*?<\/(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE)>/giu;

function extractClaudeTextBlock(rawItem: unknown): string | null {
  if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) {
    return null;
  }
  if (!("type" in rawItem) || rawItem.type !== "text") {
    return null;
  }
  if (!("text" in rawItem) || typeof rawItem.text !== "string") {
    return null;
  }
  return rawItem.text;
}

interface ClaudeOwnerRecordLike {
  readonly type: string;
  readonly isMeta?: boolean | undefined;
  readonly isSidechain?: boolean | undefined;
  readonly isCompactSummary?: boolean | undefined;
  readonly content?: unknown;
  readonly message?: Readonly<Record<string, unknown>> | undefined;
}

interface AgyOwnerStepLike {
  readonly type: string;
  readonly content?: string | undefined;
}

function isClaudeLocalCommandWrapper(text: string): boolean {
  return (
    CLAUDE_LOCAL_COMMAND_BLOCK_RE.test(text) ||
    CLAUDE_LOCAL_COMMAND_MULTI_BLOCK_RE.test(text)
  );
}

function stripClaudeSystemReminders(text: string): string {
  return text.replace(CLAUDE_SYSTEM_REMINDER_RE, "").trim();
}

function cleanClaudeOwnerText(rawText: string): string | null {
  if (isClaudeLocalCommandWrapper(rawText)) {
    return null;
  }
  const cleaned = stripClaudeSystemReminders(rawText);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Reports whether a Claude Code transcript record is metadata or sidechain
 * chatter that must be excluded from both conversation view and owner quotes.
 */
export function isClaudeIgnoredMetaOrSidechain(rec: ClaudeOwnerRecordLike): boolean {
  return rec.isMeta === true || rec.isSidechain === true;
}

/**
 * Reports whether a Claude Code transcript record represents an owner-authored
 * user turn (excluding meta, sidechain, and compact summary records).
 */
export function isClaudeOwnerRecord(rec: ClaudeOwnerRecordLike): boolean {
  return (
    !isClaudeIgnoredMetaOrSidechain(rec) &&
    rec.isCompactSummary !== true &&
    rec.type === "user"
  );
}

/**
 * Resolves the raw `content` payload of a Claude Code record, falling back
 * from `message.content` to top-level `content`.
 */
export function getClaudeRecordContent(rec: ClaudeOwnerRecordLike): unknown {
  return rec.message?.["content"] ?? rec.content;
}

/**
 * Extracts owner-authored text from a Claude Code user `content` value
 * (string or content-item array). Drops local-command wrappers, system
 * reminders, tool results, and non-text blocks; joins remaining text parts
 * with newlines. Returns `null` when no owner-authored text remains.
 */
export function extractClaudeOwnerTextFromContent(content: unknown): string | null {
  if (typeof content === "string") {
    return cleanClaudeOwnerText(content);
  }
  if (!Array.isArray(content)) {
    return null;
  }
  const textParts: string[] = [];
  for (const rawItem of content) {
    const rawText = extractClaudeTextBlock(rawItem);
    if (rawText === null) continue;
    const cleaned = cleanClaudeOwnerText(rawText);
    if (cleaned !== null) {
      textParts.push(cleaned);
    }
  }
  const combined = textParts.join("\n").trim();
  return combined.length > 0 ? combined : null;
}

/**
 * Extracts the owner-authored message from a parsed Claude Code transcript
 * record, or returns `null` if the record is not an owner message or has no
 * owner-authored text.
 */
export function extractClaudeOwnerMessageFromRecord(
  rec: ClaudeOwnerRecordLike,
): string | null {
  if (!isClaudeOwnerRecord(rec)) {
    return null;
  }
  return extractClaudeOwnerTextFromContent(getClaudeRecordContent(rec));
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

/**
 * Reports whether a parsed agy transcript step is an owner `USER_INPUT` turn.
 */
export function isAgyOwnerStep(step: AgyOwnerStepLike): boolean {
  return step.type === "USER_INPUT";
}

/**
 * Extracts the owner-authored message from a parsed agy transcript step, or
 * returns `null` when the step is not `USER_INPUT` or becomes empty after
 * stripping wrappers.
 */
export function extractAgyOwnerMessageFromStep(
  step: AgyOwnerStepLike,
): string | null {
  if (!isAgyOwnerStep(step)) {
    return null;
  }
  const stripped = stripAgyUserWrappers(step.content ?? "").trim();
  return stripped.length > 0 ? stripped : null;
}
