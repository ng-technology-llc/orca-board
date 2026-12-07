import {
  isAgentStatusSendable,
  type AgentId,
  type AgentSummary,
  type SendAgentMessageOutput,
  type SendableAgentStatus,
} from "@orca-board/contract";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import {
  classifyApiError,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
} from "./api-client.ts";
import {
  readImageAsDataUrl,
  validateImageFileForUpload,
  type ComposerImageItem,
} from "./image-attachments.ts";

export interface UseComposerControllerParams {
  readonly apiBundle: BoardApiClientBundle;
  readonly agent: AgentSummary | null;
  readonly isLocked: boolean;
  readonly onMessageSent: (
    output: SendAgentMessageOutput,
    sentText: string,
  ) => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

export interface ComposerController {
  readonly text: string;
  readonly setText: (next: string) => void;
  readonly images: readonly ComposerImageItem[];
  readonly sending: boolean;
  readonly errorCode: BoardApiErrorCode | null;
  readonly canSubmit: boolean;
  readonly addFiles: (files: readonly File[]) => void;
  readonly removeImage: (localId: string) => void;
  readonly send: () => void;
}

interface UploadImageRequest {
  readonly localId: string;
  readonly agentId: AgentId;
  readonly expectedStatus: SendableAgentStatus;
  readonly file: File;
}

function createPendingImageItem(
  localId: string,
  file: File,
  mimeType: string,
): ComposerImageItem {
  return {
    localId,
    name: file.name.length > 0 ? file.name : `${localId}.png`,
    mimeType,
    sizeBytes: file.size,
    previewDataUrl: null,
    status: "uploading",
    imageId: null,
    errorCode: null,
  };
}

function useImageUploadMutation(params: {
  readonly apiBundle: BoardApiClientBundle;
  readonly setImages: React.Dispatch<React.SetStateAction<readonly ComposerImageItem[]>>;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
  readonly onError: (code: BoardApiErrorCode | null) => void;
}) {
  return useMutation({
    mutationFn: async (req: UploadImageRequest) => {
      const previewDataUrl = await readImageAsDataUrl(req.file);
      params.setImages((prev) =>
        prev.map((item) =>
          item.localId === req.localId ? { ...item, previewDataUrl } : item,
        ),
      );
      const uploaded = await params.apiBundle.client.agents.uploadImage({
        agentId: req.agentId,
        expectedStatus: req.expectedStatus,
        file: req.file,
      });
      return { localId: req.localId, imageId: uploaded.imageId };
    },
    onSuccess: ({ localId, imageId }) => {
      params.setImages((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: "ready", imageId, errorCode: null }
            : item,
        ),
      );
    },
    onError: (err: unknown, req) => {
      const code = classifyApiError(err);
      if (code === "UNAUTHORIZED") params.onUnauthorized();
      else if (code === "CONTRACT_VERSION_MISMATCH") params.onVersionMismatch();
      else {
        params.onError(code);
        params.setImages((prev) =>
          prev.map((item) =>
            item.localId === req.localId
              ? { ...item, status: "error", errorCode: code }
              : item,
          ),
        );
      }
    },
  });
}

function useImageUploadQueue(params: {
  readonly apiBundle: BoardApiClientBundle;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
  readonly onError: (code: BoardApiErrorCode | null) => void;
}) {
  const [images, setImages] = useState<readonly ComposerImageItem[]>([]);
  const nextImageSeqRef = useRef<number>(1);
  const uploadMutation = useImageUploadMutation({ ...params, setImages });

  const enqueueFiles = (
    files: readonly File[],
    agentId: AgentId,
    expectedStatus: SendableAgentStatus,
  ): void => {
    let count = images.length;
    for (const file of files) {
      const validation = validateImageFileForUpload(file, count);
      if (!validation.ok) {
        params.onError(validation.code);
        continue;
      }
      count += 1;
      const localId = `img-${String(nextImageSeqRef.current)}`;
      nextImageSeqRef.current += 1;
      params.onError(null);
      setImages((prev) => [...prev, createPendingImageItem(localId, file, validation.mimeType)]);
      uploadMutation.mutate({ localId, agentId, expectedStatus, file });
    }
  };

  return {
    images,
    enqueueFiles,
    removeImage: (localId: string): void => {
      setImages((prev) => prev.filter((item) => item.localId !== localId));
    },
    clearImages: (): void => {
      setImages([]);
    },
  };
}

function useSendMessageMutation(params: {
  readonly apiBundle: BoardApiClientBundle;
  readonly onSuccess: (output: SendAgentMessageOutput, sentText: string) => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
  readonly onError: (code: BoardApiErrorCode) => void;
}) {
  return useMutation({
    mutationFn: async (input: {
      readonly agentId: AgentId;
      readonly expectedStatus: SendableAgentStatus;
      readonly text: string;
      readonly imageIds: readonly NonNullable<ComposerImageItem["imageId"]>[];
    }) => {
      const output = await params.apiBundle.client.agents.sendMessage({
        agentId: input.agentId,
        expectedStatus: input.expectedStatus,
        text: input.text,
        ...(input.imageIds.length > 0 ? { imageIds: [...input.imageIds] } : {}),
      });
      return { output, sentText: input.text };
    },
    onSuccess: ({ output, sentText }) => {
      params.onSuccess(output, sentText);
    },
    onError: (err: unknown) => {
      const code = classifyApiError(err);
      if (code === "UNAUTHORIZED") params.onUnauthorized();
      else if (code === "CONTRACT_VERSION_MISMATCH") params.onVersionMismatch();
      else params.onError(code);
    },
  });
}

export function useComposerController(
  params: UseComposerControllerParams,
): ComposerController {
  const { apiBundle, agent, isLocked, onUnauthorized, onVersionMismatch } = params;
  const [text, setText] = useState<string>("");
  const [errorCode, setErrorCode] = useState<BoardApiErrorCode | null>(null);
  const uploadQueue = useImageUploadQueue({
    apiBundle, onUnauthorized, onVersionMismatch, onError: setErrorCode,
  });
  const sendMutation = useSendMessageMutation({
    apiBundle,
    onSuccess: (output, sentText) => {
      setText("");
      uploadQueue.clearImages();
      setErrorCode(null);
      params.onMessageSent(output, sentText);
    },
    onUnauthorized, onVersionMismatch, onError: setErrorCode,
  });

  const sendableStatus: SendableAgentStatus | null =
    !isLocked && agent !== null && isAgentStatusSendable(agent.status) ? agent.status : null;
  const hasUploading = uploadQueue.images.some((item) => item.status === "uploading");
  const readyImageIds = uploadQueue.images
    .map((item) => item.imageId)
    .filter((id): id is NonNullable<typeof id> => id !== null);
  const canSubmit =
    sendableStatus !== null &&
    !sendMutation.isPending &&
    !hasUploading &&
    (text.trim().length > 0 || readyImageIds.length > 0);

  return {
    text, setText, images: uploadQueue.images, sending: sendMutation.isPending,
    errorCode, canSubmit,
    addFiles: (files) => {
      if (agent !== null && sendableStatus !== null) {
        uploadQueue.enqueueFiles(files, agent.id, sendableStatus);
      }
    },
    removeImage: uploadQueue.removeImage,
    send: () => {
      if (!canSubmit || agent === null) return;
      setErrorCode(null);
      sendMutation.mutate({
        agentId: agent.id, expectedStatus: sendableStatus, text, imageIds: readyImageIds,
      });
    },
  };
}
