import type { ReactNode } from 'react';

export type TempChatsType = {
  id: string;
  name: string;
  chats_data: {
    id: string;
    content: ReactNode | string;
    time: Date;
    is_me: boolean;
  }[];
  status: 'read' | 'unread';
  lastMessage?: string;
  lastMessageTime?: string;
  unreadCount?: number;
  participants?: string[];
  clientId?: string;
};
