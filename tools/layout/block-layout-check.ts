import type { LayoutRuleViolation } from "./naming-rules.ts";
import { OPENED_LAYOUT_BLOCKS } from "./opened-blocks.ts";
import { checkBlockSourceRules } from "./source-rules.ts";
import { checkBlockStructureAndNaming } from "./structure-rules.ts";

export async function checkOpenedBlockLayouts(
  sortedFiles: readonly string[],
  readTrackedFileText: (filePath: string) => Promise<string | null>,
  openedBlocks: readonly string[] = OPENED_LAYOUT_BLOCKS,
): Promise<LayoutRuleViolation[]> {
  const violations: LayoutRuleViolation[] = [];

  for (const block of openedBlocks) {
    const prefix = `${block}/`;
    const blockFiles = sortedFiles.filter((filePath) => filePath.startsWith(prefix));
    if (blockFiles.length === 0) continue;

    violations.push(...checkBlockStructureAndNaming(block, blockFiles));
    violations.push(
      ...(await checkBlockSourceRules(block, blockFiles, readTrackedFileText)),
    );
  }

  return violations;
}
