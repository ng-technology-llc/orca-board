import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

export interface FileSha256AndSize {
  readonly sha256: string;
  readonly sizeBytes: number;
}

export async function computeFileSha256AndSize(
  filePath: string,
): Promise<FileSha256AndSize> {
  const digest = createHash("sha256");
  let sizeBytes = 0;
  for await (const piece of createReadStream(filePath)) {
    const chunk = Buffer.isBuffer(piece)
      ? piece
      : Buffer.from(String(piece), "utf8");
    sizeBytes += chunk.byteLength;
    digest.update(chunk);
  }
  return { sha256: digest.digest("hex"), sizeBytes };
}
