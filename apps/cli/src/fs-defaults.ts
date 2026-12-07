import { access, readFile, realpath } from "node:fs/promises";

function isMissingFileError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err.code === "ENOENT" || err.code === "ENOTDIR")
  );
}

export async function defaultReadFileText(
  filePath: string,
): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (err: unknown) {
    if (isMissingFileError(err)) {
      return null;
    }
    throw err;
  }
}

export async function defaultResolveRealPath(
  filePath: string,
): Promise<string | null> {
  try {
    return await realpath(filePath);
  } catch (err: unknown) {
    if (isMissingFileError(err)) {
      return null;
    }
    throw err;
  }
}

export async function defaultFileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch (err: unknown) {
    if (isMissingFileError(err)) {
      return false;
    }
    throw err;
  }
}
