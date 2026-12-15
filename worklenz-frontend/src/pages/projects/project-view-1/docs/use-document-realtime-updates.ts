import { useEffect, useRef } from 'react';
import { projectDocumentsApiService } from '@/api/projects/docs/project-documents.api.service';
import { SocketEvents } from '@/shared/socket-events';
import { useSocket } from '@/socket/socketContext';
import { IProjectDocument } from '@/types/project/project-documents.types';

interface DocumentUpdatedSocketPayload {
  documentId?: string;
  updatedAt?: string;
  deleted?: boolean;
}

interface RealtimeHandlers {
  /** `updated_at` of the version this client currently holds. */
  getKnownUpdatedAt: () => string | null | undefined;
  /** True when there are no unsaved local edits. */
  isClean: () => boolean;
  /** Local copy is clean: adopt the newer remote document. */
  onApply: (document: IProjectDocument) => void;
  /** Local copy has unsaved edits: surface the "This page was updated" alert. */
  onConflict: (document: IProjectDocument) => void;
  /** Another collaborator deleted this page. */
  onDeleted?: () => void;
}

/**
 * Subscribes to document-scoped Socket.IO notifications. The payload carries no
 * content; on a newer version the client refetches through its own authorized GET.
 * Own saves (including other tabs of the same user) are ignored by comparing
 * `updated_at` against the version already held.
 */
export const useDocumentRealtimeUpdates = (documentId: string | null, handlers: RealtimeHandlers) => {
  const { socket, connected } = useSocket();
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!socket || !connected || !documentId) return;
    let cancelled = false;

    const handleDocumentUpdated = async (payload?: DocumentUpdatedSocketPayload) => {
      if (payload?.documentId !== documentId) return;
      if (payload.deleted) {
        handlersRef.current.onDeleted?.();
        return;
      }
      if (payload.updatedAt && payload.updatedAt === handlersRef.current.getKnownUpdatedAt()) return;
      try {
        const response = await projectDocumentsApiService.getById(documentId);
        const latest = response.body;
        if (cancelled || !latest || latest.id !== documentId) return;
        const h = handlersRef.current;
        if (latest.updated_at === h.getKnownUpdatedAt()) return;
        if (h.isClean()) h.onApply(latest);
        else h.onConflict(latest);
      } catch {
        // Access revoked or transient failure: stay on the local copy.
      }
    };

    socket.emit(SocketEvents.JOIN_OR_LEAVE_DOCUMENT_ROOM.toString(), { id: documentId, type: 'join' });
    socket.on(SocketEvents.DOCUMENT_UPDATED.toString(), handleDocumentUpdated);

    return () => {
      cancelled = true;
      socket.off(SocketEvents.DOCUMENT_UPDATED.toString(), handleDocumentUpdated);
      socket.emit(SocketEvents.JOIN_OR_LEAVE_DOCUMENT_ROOM.toString(), { id: documentId, type: 'leave' });
    };
  }, [socket, connected, documentId]);
};
