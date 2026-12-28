import { IUserType } from '../user.types';

export interface IWorklenzAlert {
  description: string;
  type: 'success' | 'info' | 'warning' | 'error';
}

export interface ILocalSession extends IUserType {
  language?: string;
  team_id?: string;
  team_name?: string;
  owner?: boolean;
  demo_data?: boolean;
  is_admin?: boolean;
  is_member?: boolean;
  role_name?: string;
  is_guest?: boolean;
  /** Phase 5 — may create projects from templates (Owner/Admin always true). */
  can_create_projects_from_templates?: boolean;
  build_v?: string;
  is_google?: boolean;
  has_password?: boolean;
  email_verified?: boolean;
  email_verification_enabled?: boolean;
  /** The account was created by accepting an invitation, not by creating a workspace. */
  signed_up_via_invitation?: boolean;
  setup_completed?: boolean;
  my_setup_completed?: boolean;
  timezone?: string;
  timezone_name?: string;
  avatar_url?: string;
  joined_date?: string;
  last_updated?: string;
  user_no?: number;
  team_member_id?: string;
  alerts?: Array<IWorklenzAlert>;
  is_expired?: boolean;
  subscription_status?: string;
  subscription_type?: string;
  plan_name?: string;
  trial_expire_date?: string;
  valid_till_date?: string;
  // Plan trial fields
  active_plan_trial?: string; // 'BUSINESS', 'ENTERPRISE', etc.
  plan_trial_end_date?: string; // End date of plan trial
  plan_trial_plan_id?: string; // ID of the plan trial plan
  trial_days_remaining?: number; // Days remaining in plan trial
  trial_plan_display_name?: string; // Display name of trial plan
  is_plan_trial?: boolean; // Quick flag for plan trial status
  post_trial_plan_name?: string; // Plan the user will drop to once the active trial ends
  last_expired_trial_id?: string | null;
  // Manual override flags
  business_plan_override?: boolean; // Manual override for business plan feature access
  business_features_enabled?: boolean;
  deployment_mode?: 'cloud' | 'self_hosted';
  team_member_limit_override?: boolean; // Manual override to bypass team member limits
  // AppSumo eligibility
  appsumo_business_eligible?: boolean; // True if user has 5+ redeemed coupon codes
  redeemed_codes_count?: number; // Number of redeemed coupon codes
  // Subscription/seat metadata (from deserialize_user/checkTeamSubscriptionStatus)
  team_member_count?: number;
  effective_user_limit?: number;
  base_user_limit?: number;
  ltd_users?: number;
  // Resolved plan entitlements (backend resolveEntitlements). Gates read it through canUseFeature() in subscription-utils.
  entitlements?: {
    tier: 'free' | 'pro' | 'business' | 'enterprise';
    features: string[];
    guest_limit: number; // -1 = unlimited
    seat_limit: number | null; // -1 = unlimited, null = unknown
    primary_source: string;
    enforced: boolean; // true when gates follow entitlements (backend ENTITLEMENTS_ENFORCE=on)
  };
  // Timestamp fields
  created_at?: string;
  updated_at?: string;
  // Mobile app banner
  mobile_app_banner_dismissed?: boolean;
  // AppSumo popup: backend-configurable reappearance interval in days
  appsumo_popup_frequency_days?: number;
  // Release 3: Trial end & member overage lifecycle
  is_read_only?: boolean;
  downgrade_grace_ends_at?: string | null;
  trial_end_screen_seen_at?: string | null;
}
