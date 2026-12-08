import type {
  FrontGateBlockId,
  FrontGateBlockedItem,
  GetIsolationStatusOutput,
  IsolationState,
  ListFrontGateBlockedOutput,
} from "@orca-board/contract";
import type { BoardApiErrorCode } from "./api-client.ts";
import { ObservableState } from "./observable-store.ts";

export type FrontGateFilterStatus = "pending" | "all";

export type FrontGateFeedbackNotice =
  | { readonly kind: "approved"; readonly blockId: FrontGateBlockId }
  | { readonly kind: "already_approved"; readonly blockId: FrontGateBlockId }
  | { readonly kind: "fingerprint_mismatch"; readonly blockId: FrontGateBlockId }
  | { readonly kind: "not_found"; readonly blockId: FrontGateBlockId }
  | { readonly kind: "approval_forbidden"; readonly blockId: FrontGateBlockId }
  | { readonly kind: "board_device_required"; readonly blockId: FrontGateBlockId }
  | {
      readonly kind: "error";
      readonly blockId: FrontGateBlockId;
      readonly errorCode: BoardApiErrorCode;
    };

export interface FrontGateStoreSnapshot {
  readonly items: readonly FrontGateBlockedItem[];
  readonly pendingCount: number;
  readonly filterStatus: FrontGateFilterStatus;
  readonly hasLoadedBlocked: boolean;
  readonly isLoadingBlocked: boolean;
  readonly blockedErrorCode: BoardApiErrorCode | null;
  readonly approvingIds: ReadonlySet<FrontGateBlockId>;
  readonly feedback: FrontGateFeedbackNotice | null;
  readonly isolationStatus: GetIsolationStatusOutput | null;
  readonly hasLoadedIsolation: boolean;
  readonly isLoadingIsolation: boolean;
  readonly isolationErrorCode: BoardApiErrorCode | null;
  readonly isolationHintState: IsolationState | null;
}

export interface FrontGateStore {
  getSnapshot(): FrontGateStoreSnapshot;
  subscribe(listener: () => void): () => void;
  setFilterStatus(status: FrontGateFilterStatus): void;
  setBlockedLoading(loading: boolean): void;
  replaceBlockedList(output: ListFrontGateBlockedOutput): void;
  setBlockedError(code: BoardApiErrorCode | null): void;
  beginApproving(blockId: FrontGateBlockId): boolean;
  finishApproving(blockId: FrontGateBlockId): void;
  applyApprovedItem(item: FrontGateBlockedItem): void;
  removeBlockedItem(blockId: FrontGateBlockId): void;
  setFeedback(feedback: FrontGateFeedbackNotice | null): void;
  setIsolationLoading(loading: boolean): void;
  applyIsolationHint(state: IsolationState | null): void;
  replaceIsolationStatus(output: GetIsolationStatusOutput): void;
  setIsolationError(code: BoardApiErrorCode | null): void;
  clearAll(): void;
}

const EMPTY_APPROVING_IDS: ReadonlySet<FrontGateBlockId> = new Set();

const INITIAL_SNAPSHOT: FrontGateStoreSnapshot = {
  items: [],
  pendingCount: 0,
  filterStatus: "pending",
  hasLoadedBlocked: false,
  isLoadingBlocked: false,
  blockedErrorCode: null,
  approvingIds: EMPTY_APPROVING_IDS,
  feedback: null,
  isolationStatus: null,
  hasLoadedIsolation: false,
  isLoadingIsolation: false,
  isolationErrorCode: null,
  isolationHintState: null,
};

class FrontGateStoreImpl
  extends ObservableState<FrontGateStoreSnapshot>
  implements FrontGateStore
{
  private readonly activeApprovals = new Set<FrontGateBlockId>();

  constructor() {
    super(INITIAL_SNAPSHOT);
  }

  setFilterStatus(status: FrontGateFilterStatus): void {
    if (this.snapshot.filterStatus === status) return;
    this.setSnapshot({ ...this.snapshot, filterStatus: status });
  }

  setBlockedLoading(loading: boolean): void {
    if (this.snapshot.isLoadingBlocked === loading) return;
    this.setSnapshot({ ...this.snapshot, isLoadingBlocked: loading });
  }

  replaceBlockedList(output: ListFrontGateBlockedOutput): void {
    this.setSnapshot({
      ...this.snapshot,
      items: output.items,
      pendingCount: output.pendingCount,
      hasLoadedBlocked: true,
      isLoadingBlocked: false,
      blockedErrorCode: null,
    });
  }

  setBlockedError(code: BoardApiErrorCode | null): void {
    if (this.snapshot.blockedErrorCode === code && !this.snapshot.isLoadingBlocked) {
      return;
    }
    this.setSnapshot({
      ...this.snapshot,
      isLoadingBlocked: false,
      blockedErrorCode: code,
    });
  }

  beginApproving(blockId: FrontGateBlockId): boolean {
    if (this.activeApprovals.has(blockId)) return false;
    this.activeApprovals.add(blockId);
    this.setSnapshot({
      ...this.snapshot,
      approvingIds: new Set(this.activeApprovals),
    });
    return true;
  }

  finishApproving(blockId: FrontGateBlockId): void {
    if (!this.activeApprovals.delete(blockId)) return;
    this.setSnapshot({
      ...this.snapshot,
      approvingIds: new Set(this.activeApprovals),
    });
  }

  applyApprovedItem(item: FrontGateBlockedItem): void {
    const wasPending = this.snapshot.items.some(
      (entry) => entry.id === item.id && entry.status === "pending",
    );
    const nextItems =
      this.snapshot.filterStatus === "pending"
        ? this.snapshot.items.filter((entry) => entry.id !== item.id)
        : this.snapshot.items.map((entry) =>
            entry.id === item.id ? item : entry,
          );
    const nextPending = wasPending
      ? Math.max(0, this.snapshot.pendingCount - 1)
      : this.snapshot.pendingCount;
    this.setSnapshot({
      ...this.snapshot,
      items: nextItems,
      pendingCount: nextPending,
    });
  }

  removeBlockedItem(blockId: FrontGateBlockId): void {
    const existing = this.snapshot.items.find((entry) => entry.id === blockId);
    if (existing === undefined) return;
    const nextPending =
      existing.status === "pending"
        ? Math.max(0, this.snapshot.pendingCount - 1)
        : this.snapshot.pendingCount;
    this.setSnapshot({
      ...this.snapshot,
      items: this.snapshot.items.filter((entry) => entry.id !== blockId),
      pendingCount: nextPending,
    });
  }

  setFeedback(feedback: FrontGateFeedbackNotice | null): void {
    this.setSnapshot({ ...this.snapshot, feedback });
  }

  setIsolationLoading(loading: boolean): void {
    if (this.snapshot.isLoadingIsolation === loading) return;
    this.setSnapshot({ ...this.snapshot, isLoadingIsolation: loading });
  }

  applyIsolationHint(state: IsolationState | null): void {
    if (this.snapshot.isolationHintState === state) return;
    this.setSnapshot({ ...this.snapshot, isolationHintState: state });
  }

  replaceIsolationStatus(output: GetIsolationStatusOutput): void {
    this.setSnapshot({
      ...this.snapshot,
      isolationStatus: output,
      hasLoadedIsolation: true,
      isLoadingIsolation: false,
      isolationErrorCode: null,
      isolationHintState: null,
    });
  }

  setIsolationError(code: BoardApiErrorCode | null): void {
    if (this.snapshot.isolationErrorCode === code && !this.snapshot.isLoadingIsolation) {
      return;
    }
    this.setSnapshot({
      ...this.snapshot,
      isLoadingIsolation: false,
      isolationErrorCode: code,
    });
  }

  clearAll(): void {
    this.activeApprovals.clear();
    this.setSnapshot(INITIAL_SNAPSHOT);
  }
}

export function createFrontGateStore(): FrontGateStore {
  return new FrontGateStoreImpl();
}
