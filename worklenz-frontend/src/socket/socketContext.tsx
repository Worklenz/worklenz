import React, { createContext, useContext, useEffect, useState, useRef } from 'react';
import io, { Socket } from 'socket.io-client';

import { SOCKET_CONFIG } from './config';
import logger from '@/utils/errorLogger';
import { Modal } from '@/shared/antd-imports';
import { SocketEvents } from '@/shared/socket-events';
import { getUserSession } from '@/utils/session-helper';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { verifyAuthentication } from '@/features/auth/authSlice';
import { fetchBillingInfo } from '@/features/admin-center/admin-center.slice';

// Global socket instance to prevent multiple connections in StrictMode
let globalSocketInstance: Socket | null = null;

interface SocketContextType {
  socket: Socket | null;
  connected: boolean;
  modalContextHolder: React.ReactElement<any>;
}

/** Exported so tests can provide a fake socket. */
export const SocketContext = createContext<SocketContextType | null>(null);

export const SocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const dispatch = useAppDispatch();
  const socketRef = useRef<Socket | null>(null);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [modal, contextHolder] = Modal.useModal();
  const profile = getUserSession();
  const isInitialized = useRef(false); // Track if socket is already initialized

  // Initialize socket connection
  useEffect(() => {
    // Prevent duplicate initialization
    if (isInitialized.current) {
      return;
    }

    // Only create a new socket if one doesn't exist globally or locally
    if (!socketRef.current && !globalSocketInstance) {
      isInitialized.current = true;
      globalSocketInstance = io(SOCKET_CONFIG.url, {
        ...SOCKET_CONFIG.options,
        // Connect only after listeners (incl. LOGIN-on-connect) are registered.
        autoConnect: false,
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        timeout: 20000,
      });
      socketRef.current = globalSocketInstance;
      setSocket(globalSocketInstance);
    } else if (globalSocketInstance && !socketRef.current) {
      // Reuse existing global socket instance
      socketRef.current = globalSocketInstance;
      setSocket(globalSocketInstance);
      isInitialized.current = true;
    }

    const socket = socketRef.current;

    // Only proceed if socket exists
    if (!socket) return;
    

    // Re-bind users.socket_id on every connect (including silent reconnects).
    // Without this, disconnect clears socket_id and peers stop receiving
    // PROJECT_UPDATES_AVAILABLE / REST-triggered room broadcasts until a hard refresh.
    socket.on('connect', () => {
      logger.info('Socket connected');
      setConnected(true);
      const session = getUserSession();
      if (session?.id) {
        socket.emit(SocketEvents.LOGIN.toString(), session.id);
      }
    });

    socket.on(SocketEvents.LOGIN.toString(), () => {
      logger.info('Socket login success');
    });

    socket.on('connect_error', error => {
      logger.error('Connection error', { error });
      setConnected(false);
      // Connection error alerts hidden for better UX
    });

    socket.on('disconnect', () => {
      logger.info('Socket disconnected');
      setConnected(false);
      // Disconnect alerts hidden for better UX
      // Do not emit LOGOUT here — the socket is already disconnected, and the
      // server clears users.socket_id in on_disconnect.
    });

    // Add team-related socket events
    socket.on(SocketEvents.INVITATIONS_UPDATE.toString(), (message: string) => {
      logger.info(message);
    });

    socket.on(SocketEvents.SESSION_REVOKED.toString(), () => {
      window.location.assign('/auth/logging-out');
    });

    const handleEntitlementsUpdated = () => {
      void dispatch(verifyAuthentication(true));
      void dispatch(fetchBillingInfo());
    };

    socket.on('org:entitlements_updated', handleEntitlementsUpdated);

    socket.on(
      SocketEvents.TEAM_MEMBER_REMOVED.toString(),
      (data: { teamId: string; message: string; removedUserId?: string }) => {
        if (!data) return;

        // Only show the modal if:
        // 1. If removedUserId is provided (new format), verify current user is the removed one
        // 2. If removedUserId is not provided (old format for backward compatibility), show the modal based on team_id match
        const shouldShowModal = data.removedUserId !== undefined
          ? profile && profile.id === data.removedUserId && profile.team_id === data.teamId
          : profile && profile.team_id === data.teamId;

        if (shouldShowModal) {
          modal.confirm({
            title: 'You no longer have permissions to stay on this team!',
            content: data.message,
            closable: false,
            cancelButtonProps: { disabled: true },
            onOk: () => window.location.reload(),
          });
        }
      }
    );

    // Connect after setting up listeners
    socket.connect();

    // Cleanup function
    return () => {
      if (socketRef.current) {
        // Remove all listeners first
        socketRef.current.off('connect');
        socketRef.current.off('connect_error');
        socketRef.current.off('disconnect');
        socketRef.current.off(SocketEvents.LOGIN.toString());
        socketRef.current.off(SocketEvents.INVITATIONS_UPDATE.toString());
        socketRef.current.off(SocketEvents.TEAM_MEMBER_REMOVED.toString());
        socketRef.current.off(SocketEvents.SESSION_REVOKED.toString());
        socketRef.current.off('org:entitlements_updated', handleEntitlementsUpdated);
        socketRef.current.removeAllListeners();

        // Then close the connection
        socketRef.current.close();
        socketRef.current = null;
        globalSocketInstance = null;
        isInitialized.current = false;
        setSocket(null);
      }
    };
  }, []);

  const value = {
    socket: socket,
    connected,
    modalContextHolder: contextHolder,
  };

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
};

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error('useSocket must be used within a SocketProvider');
  }
  return context;
};
