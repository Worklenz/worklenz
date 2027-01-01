/** Target records a share link can open in the client portal. */
export type ShareLinkTargetType = 'approval' | 'change_request' | 'invoice' | 'thread' | 'project';

export type ShareLinkChannel = 'whatsapp' | 'copy';

/** Most recent nudge recorded for an inbox item, approval, or change request. */
export interface LastNudge {
  at: string;
  by_name: string;
  channel: ShareLinkChannel;
  contact_name: string;
}

export interface CreateShareLinkRequest {
  contact_id: string;
  target_type?: ShareLinkTargetType | null;
  target_id?: string | null;
  channel: ShareLinkChannel;
  /** Default true. Setting false only records the nudge (whatsapp only). */
  include_link?: boolean;
}

export interface CreateShareLinkResponse {
  url: string | null;
  expires_at: string | null;
  sign_in_required: boolean;
  contact_name: string;
  contact_phone: string | null;
  contact_language: string;
}

export interface ShareLinkRecipient {
  contact_id: string;
  name: string;
  email: string;
  phone: string | null;
  language: string;
  sign_in_required: boolean;
}

export interface ShareLinkRecipientsParams {
  client_id: string;
  target_type?: ShareLinkTargetType | null;
  target_id?: string | null;
}

export interface ShareLinkRecipientsResponse {
  recipients: ShareLinkRecipient[];
  client_name: string;
  item_label: string | null;
  workspace_name: string;
  sender_name: string;
}
