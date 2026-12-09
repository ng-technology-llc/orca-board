import {
  createTarStreamParser,
  type InspectedTarEntry,
  type TarInspectFailure,
  type TarInspectResult,
  type TarParseEvent,
} from "./tar-inspect.ts";

export interface TarExtractFileHandle {
  write(chunk: Uint8Array): Promise<void>;
  chmod(mode: number): Promise<void>;
  close(): Promise<void>;
}

export interface TarExtractFs {
  ensureDir(relPath: string): Promise<void>;
  openExclusiveFile(relPath: string, mode: number): Promise<TarExtractFileHandle>;
  createSymlink(relPath: string, target: string): Promise<void>;
  realpathRoot(): Promise<string>;
  realpathEntry(relPath: string): Promise<string>;
}

export class TarExtractError extends Error {
  readonly failure: TarInspectFailure;

  constructor(failure: TarInspectFailure) {
    super(failure.message);
    this.name = "TarExtractError";
    this.failure = failure;
  }
}

export interface TarExtractSink {
  writeChunk(chunk: Uint8Array): Promise<void>;
  finish(): Promise<TarInspectResult>;
  abort(): Promise<void>;
}

interface SinkMutableState {
  readonly createdSymlinks: string[];
  openFile: { readonly entry: InspectedTarEntry; readonly handle: TarExtractFileHandle } | null;
}

function isResolvedPathInsideRoot(rootReal: string, resolved: string): boolean {
  const normRoot = rootReal.replaceAll("\\", "/").replace(/\/+$/u, "");
  const normResolved = resolved.replaceAll("\\", "/");
  return normResolved === normRoot || normResolved.startsWith(`${normRoot}/`);
}

async function verifyExtractedSymlinks(
  fs: TarExtractFs,
  symlinks: readonly string[],
): Promise<void> {
  if (symlinks.length === 0) return;
  const rootReal = await fs.realpathRoot();
  for (const relPath of symlinks) {
    let resolved: string;
    try {
      resolved = await fs.realpathEntry(relPath);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new TarExtractError({
        ok: false,
        code: "TAR_SYMLINK_ESCAPE",
        path: relPath,
        message: `Extracted symlink "${relPath}" could not be resolved safely (${detail}).`,
      });
    }
    if (!isResolvedPathInsideRoot(rootReal, resolved)) {
      throw new TarExtractError({
        ok: false,
        code: "TAR_SYMLINK_ESCAPE",
        path: relPath,
        message: `Extracted symlink "${relPath}" resolves outside destination root.`,
      });
    }
  }
}

async function closeActiveHandle(state: SinkMutableState): Promise<void> {
  if (state.openFile === null) return;
  const active = state.openFile;
  state.openFile = null;
  await active.handle.close();
}

async function dispatchExtractEvent(
  fs: TarExtractFs,
  state: SinkMutableState,
  event: TarParseEvent,
): Promise<void> {
  if (event.type === "entry_start") {
    const { entry } = event;
    if (entry.kind === "directory") {
      await fs.ensureDir(entry.normalizedPath);
      return;
    }
    if (entry.kind === "symlink") {
      await fs.createSymlink(entry.normalizedPath, entry.linkTarget ?? "");
      state.createdSymlinks.push(entry.normalizedPath);
      return;
    }
    const handle = await fs.openExclusiveFile(entry.normalizedPath, entry.mode);
    state.openFile = { entry, handle };
    return;
  }
  if (event.type === "entry_data") {
    if (state.openFile === null) {
      throw new TarExtractError({
        ok: false,
        code: "TAR_MALFORMED",
        message: `Unexpected tar data without open file handle for "${event.entry.normalizedPath}".`,
      });
    }
    await state.openFile.handle.write(event.chunk);
    return;
  }
  if (event.entry.kind === "file" && state.openFile !== null) {
    const active = state.openFile;
    state.openFile = null;
    if ((active.entry.mode & 0o111) !== 0) {
      await active.handle.chmod(active.entry.mode);
    }
    await active.handle.close();
  }
}

export function createTarExtractSink(fs: TarExtractFs): TarExtractSink {
  const parser = createTarStreamParser();
  const state: SinkMutableState = { createdSymlinks: [], openFile: null };

  return {
    async writeChunk(chunk: Uint8Array): Promise<void> {
      const step = parser.push(chunk);
      if (!step.ok) {
        await closeActiveHandle(state);
        throw new TarExtractError(step);
      }
      for (const event of step.events) {
        await dispatchExtractEvent(fs, state, event);
      }
    },
    async finish(): Promise<TarInspectResult> {
      await closeActiveHandle(state);
      const result = parser.finish();
      if (!result.ok) {
        throw new TarExtractError(result);
      }
      await verifyExtractedSymlinks(fs, state.createdSymlinks);
      return result;
    },
    async abort(): Promise<void> {
      await closeActiveHandle(state);
    },
  };
}
