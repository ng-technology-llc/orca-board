import { chmod, writeFile } from "node:fs/promises";

export async function writeExecutableScript(
  filePath: string,
  content: string,
): Promise<void> {
  await writeFile(filePath, content, "utf8");
  await chmod(filePath, 0o755);
}
