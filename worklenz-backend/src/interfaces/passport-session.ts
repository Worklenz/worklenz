import {IUser} from "./user";

export interface IPassportSession extends IUser {
  id?: string;
  email?: string;
  name?: string;
  owner?: boolean;
  team_id?: string;
  organization_id?: string;
  team_member_id?: string;
  team_name?: string;
  is_admin?: boolean;
  is_member?: boolean;
  is_guest?: boolean;
  is_read_only?: boolean;
  downgrade_grace_ends_at?: string | Date | null;
  trial_end_screen_seen_at?: string | Date | null;
  last_expired_trial_id?: string | null;
  post_trial_plan_name?: string | null;
  role_name?: string;
  /** Phase 5 — may create projects from templates (Owner/Admin always true). */
  can_create_projects_from_templates?: boolean;
  is_google?: boolean;
  has_password?: boolean;
  /** False until the user confirms their email address (or signs in with Google/Apple). */
  email_verified?: boolean;
  /** Mirrors EMAIL_VERIFICATION_ENABLED so the UI only nags when verification is actually on. */
  email_verification_enabled?: boolean;
  /** The account was created by accepting an invitation, not by creating a workspace. */
  signed_up_via_invitation?: boolean;
  /** Set on a password login only; see users.access_epoch. */
  access_epoch?: number;
  build_v?: string;
  timezone?: string;
  timezone_name?: string;
  socket_id?: string;
  is_expired?: boolean;
  owner_id?: string;
  /** True for a user with no workspace yet (lazy signup); they must finish account setup first. */
  needs_workspace?: boolean;
  subscription_status?: string;
  mobile_app_banner_dismissed?: boolean;
  appsumo_popup_frequency_days?: number;
  entitlements?: {
    tier: "free" | "pro" | "business" | "enterprise";
    features: string[];
    guest_limit: number; // -1 = unlimited
    seat_limit: number | null; // -1 = unlimited, null = unknown
    primary_source: string;
    enforced: boolean; // true when gates follow entitlements (ENTITLEMENTS_ENFORCE=on)
  };
  business_features_enabled?: boolean;
  deployment_mode?: "cloud" | "self_hosted";
}
