// Analytics event constants organized by feature area

// Authentication & Login
export const evt_login_page_visit = 'login_page_visit';
export const evt_login_page_login = 'login_page_login';
export const evt_login_with_email_click = 'login_with_email_click';
export const evt_login_with_google_click = 'login_with_google_click';
export const evt_login_remember_me_click = 'login_remember_me_click';

// Registration & Signup
export const evt_signup_page_visit = 'signup_page_visit';
export const evt_signup_page_signup = 'signup_page_signup';
export const evt_signup_with_email_click = 'signup_with_email_click';
export const evt_signup_with_google_click = 'signup_with_google_click';
export const evt_forgot_password_page_visit = 'forgot_password_page_visit';
export const evt_verify_reset_email_page_visit = 'verify_reset_email_page_visit';

// Account Setup & Onboarding
export const evt_account_setup_visit = 'account_setup_visit';
export const evt_account_setup_complete = 'account_setup_complete';
export const evt_account_setup_skip_invite = 'account_setup_skip_invite';
export const evt_account_setup_template_complete = 'account_setup_template_complete';

// Password Management
export const evt_reset_password_click = 'reset_password_click';

// Project Management
export const evt_projects_page_visit = 'projects_page_visit';
export const evt_projects_create_click = 'projects_create_click';
export const evt_projects_create = 'projects_create';
export const evt_projects_refresh_click = 'projects_refresh_click';
export const evt_projects_search = 'projects_search';
export const evt_projects_archive = 'projects_archive';
export const evt_projects_unarchive = 'projects_unarchive';
export const evt_projects_settings_click = 'projects_settings_click';
export const evt_projects_archive_all = 'projects_archive_all';
export const evt_projects_unarchive_all = 'projects_unarchive_all';

// Project Views & Navigation
export const evt_project_board_visit = 'project_board_visit';
export const evt_project_workload_visit = 'project_workload_visit';
export const evt_project_roadmap_visit = 'project_roadmap_visit';
export const evt_project_insights_overview_visit = 'project_insights_overview_visit';
export const evt_project_insights_members_visit = 'project_insights_members_visit';
export const evt_project_insights_tasks_visit = 'project_insights_tasks_visit';
export const evt_project_files_visit = 'project_files_visit';
export const evt_project_members_visit = 'project_members_visit';
export const evt_project_task_duplicate = 'project_task_duplicate';
export const evt_project_sub_task_duplicate = 'project_sub_task_duplicate';

// Project Actions
export const evt_project_task_create = 'project_task_create';
export const evt_project_invite_members_click = 'project_invite_members_click';
export const evt_project_invite_members = 'project_invite_members';
export const evt_project_invite_sent = 'project_invite_sent';
export const evt_project_refresh_click = 'project_refresh_click';
export const evt_project_settings_click = 'project_settings_click';
export const evt_project_import_tasks_click = 'project_import_tasks_click';
export const evt_project_import_tasks = 'project_import_tasks';
export const evt_project_update = 'project_update';

// File Management
export const evt_file_uploaded = 'file_uploaded';

// Timer & Time Tracking
export const evt_timer_started = 'timer_started';

// Client Portal
export const evt_client_portal_viewed = 'client_portal_viewed';

// Board Interactions
export const evt_project_board_open_task = 'project_board_open_task';
export const evt_project_board_transition_task = 'project_board_transition_task';
export const evt_project_board_update_task_order = 'project_board_update_task_order';
export const evt_project_board_column_setting_click = 'project_board_column_setting_click';
export const evt_project_board_create_status_click = 'project_board_create_status_click';
export const evt_project_board_create_status = 'project_board_create_status';
export const evt_project_board_create_task_click = 'project_board_create_task_click';

// Task List Management
export const evt_project_task_list_visit = 'project_task_list_visit';
export const evt_project_task_list_show_archived = 'project_task_list_show_archived';
export const evt_task_completed = 'task_completed';
export const evt_task_assigned = 'task_assigned';
export const evt_project_task_list_bulk_change_status = 'project_task_list_bulk_change_status';
export const evt_project_task_list_bulk_change_priority = 'project_task_list_bulk_change_priority';
export const evt_project_task_list_bulk_change_phase = 'project_task_list_bulk_change_phase';
export const evt_project_task_list_bulk_update_labels = 'project_task_list_bulk_update_labels';
export const evt_project_task_list_bulk_assign_me = 'project_task_list_bulk_assign_me';
export const evt_project_task_list_bulk_assign_members = 'project_task_list_bulk_assign_members';
export const evt_project_task_list_bulk_archive = 'project_task_list_bulk_archive';
export const evt_project_task_list_bulk_delete = 'project_task_list_bulk_delete';
export const evt_project_task_list_bulk_change_due_date = 'project_task_list_bulk_change_due_date';
export const evt_project_task_list_context_menu_assign_me =
  'project_task_list_context_menu_assign_me';
export const evt_project_task_list_context_menu_archive = 'project_task_list_context_menu_archive';
export const evt_project_task_list_context_menu_delete = 'project_task_list_context_menu_delete';
export const evt_project_task_list_create_task = 'project_task_list_create_task';
export const evt_project_task_list_create_subtask = 'project_task_list_create_subtask';
export const evt_project_task_list_open_task = 'project_task_list_open_task';
export const evt_project_task_list_drag_and_move = 'project_task_list_drag_and_move';
export const evt_project_task_move_project_opened = 'project_task_move_project_opened';
export const evt_project_task_move_project_confirmed = 'project_task_move_project_confirmed';
export const evt_project_task_move_project_failed = 'project_task_move_project_failed';
export const evt_project_task_list_show_fields = 'project_task_list_show_fields';
export const evt_project_task_list_search_task = 'project_task_list_search_task';

// Team & People Management
export const evt_people_page_visit = 'people_page_visit';
export const evt_team_invite_sent = 'team_invite_sent';
export const evt_people_refresh_click = 'people_refresh_click';
export const evt_people_search = 'people_search';
export const evt_people_create_click = 'people_create_click';
export const evt_people_click = 'people_click';
export const evt_people_create = 'people_create';
export const evt_people_delete = 'people_delete';
export const evt_people_activate = 'people_activate';
export const evt_people_deactivate = 'people_deactivate';
export const evt_project_import_from_template_click = 'project_import_from_template_click';

// Schedule & Planning
export const evt_schedule_page_visit = 'schedule_page_visit';

// Workload Management
export const evt_workload_drag_change_date = 'workload_drag_change_date';
export const evt_workload_drag_move = 'workload_drag_move';
export const evt_workload_task_open = 'workload_task_open';

// Roadmap Features
export const evt_roadmap_task_create = 'roadmap_task_create';
export const evt_roadmap_sub_task_create = 'roadmap_sub_task_create';
export const evt_roadmap_drag_change_date = 'roadmap_drag_change_date';
export const evt_roadmap_drag_move = 'roadmap_drag_move';
export const evt_roadmap_task_open = 'roadmap_task_open';
export const evt_roadmap_task_drag_n_sort = 'roadmap_task_drag_n_sort';

// Settings & Configuration
export const evt_settings_profile_visit = 'settings_profile_visit';
export const evt_settings_profile_avatar_upload = 'settings_profile_avatar_upload';
export const evt_settings_profile_name_change = 'settings_profile_name_change';
export const evt_settings_notifications_visit = 'settings_notifications_visit';
export const evt_settings_clients_visit = 'settings_clients_visit';
export const evt_settings_job_titles_visit = 'settings_job_titles_visit';
export const evt_settings_labels_visit = 'settings_labels_visit';
export const evt_settings_categories_visit = 'settings_categories_visit';
export const evt_settings_task_templates_visit = 'settings_task_templates_visit';
export const evt_settings_teams_visit = 'settings_teams_visit';
export const evt_settings_change_password_visit = 'settings_change_password_visit';
export const evt_settings_language_and_region_visit = 'settings_language_and_region_visit';
export const evt_settings_language_changed = 'settings_language_changed';
export const evt_settings_profile_update = 'settings_profile_update';
export const evt_settings_notifications_update = 'settings_notifications_update';
export const evt_settings_clients_create = 'settings_clients_create';
export const evt_settings_job_titles_create = 'settings_job_titles_create';
export const evt_settings_labels_delete = 'settings_labels_delete';
export const evt_settings_category_delete = 'settings_category_delete';
export const evt_settings_task_templates_delete = 'settings_task_templates_delete';
export const evt_settings_profile_picture_update = 'settings_profile_picture_update';
export const evt_settings_help_visit = 'settings_help_visit';
// One event per Help row click; the row is identified by an `item` property
// (see HelpItemId in pages/settings/help/help-settings.tsx).
export const evt_settings_help_item_click = 'settings_help_item_click';

// Theme & UI
export const evt_dark_mode_toggled = 'dark_mode_toggled';

// Custom Fields
export const evt_custom_field_enabled = 'custom_field_enabled';

// Common Actions
export const evt_common_switch_team = 'common_switch_team';
export const evt_common_display_notifications = 'common_display_notifications';
export const evt_common_logout = 'common_logout';

// Analytics & Reporting
export const evt_reporting_overview = 'reporting_overview_visit';
export const evt_reporting_allocation = 'reporting_allocation_visit';
export const evt_reporting_projects_overview = 'reporting_projects_overview_visit';
export const evt_reporting_projects_custom = 'reporting_projects_custom_visit';
export const evt_reporting_progress_tracking = 'reporting_progress_tracking_visit';
export const evt_reporting_portfolio = 'reporting_portfolio_visit';

// Billing & Subscription
export const evt_billing_current_bill = 'billing_current_bill';
export const evt_billing_configuration = 'billing_configuration';
export const evt_billing_view_plans_modal = 'billing_view_plans_modal';
export const evt_billing_pause_plan = 'billing_pause_plan';
export const evt_billing_resume_plan = 'billing_resume_plan';
export const evt_billing_add_more_seats = 'billing_add_more_seats';
export const evt_business_trial_upgrade_nav_bar = 'business_trial_upgrade_nav_bar';
export const evt_billing_profile_dropdown_click = 'billing_profile_dropdown_click';
export const evt_upgrade_plan_click = 'upgrade_plan_click';
export const evt_current_bill_click = 'current_bill_click';
export const evt_billing_configuration_click = 'billing_configuration_click';
export const evt_trial_converted = 'trial_converted';

// Client Portal
export const evt_client_portal_share = 'client_portal_share';

// Paywall & Restrictions
export const evt_paywall_hit = 'paywall_hit';

// Signup & Onboarding
export const evt_signup_completed = 'signup_completed';

// Admin Center
export const evt_admin_center_teams_visit = 'admin_center_teams_visit';
export const evt_admin_center_users_visit = 'admin_center_users_visit';
export const evt_admin_center_overview_visit = 'admin_center_overview_visit';
export const evt_admin_center_teams_delete = 'admin_center_teams_delete';
export const evt_admin_center_team_settings = 'admin_center_team_settings';
export const evt_admin_center_projects_visit = 'admin_center_projects_visit';

// Project Preferences
export const evt_project_default_view_pinned = 'pin_default_project_view';

// AppSumo upsell funnel events
export const evt_appsumo_upgrade_prompt_shown = 'appsumo_upgrade_prompt_shown';
export const evt_appsumo_upgrade_prompt_dismissed = 'appsumo_upgrade_prompt_dismissed';
export const evt_appsumo_upgrade_now_clicked = 'appsumo_upgrade_now_clicked';
export const evt_appsumo_upgrade_modal_viewed = 'appsumo_upgrade_modal_viewed';
export const evt_appsumo_upgrade_modal_dismissed = 'appsumo_upgrade_modal_dismissed';
export const evt_appsumo_upgrade_plan_selected = 'appsumo_upgrade_plan_selected';
export const evt_appsumo_upgrade_talk_to_sales_clicked = 'appsumo_upgrade_talk_to_sales_clicked';
export const evt_appsumo_seat_limit_blocking_modal_shown = 'appsumo_seat_limit_blocking_modal_shown';
export const evt_appsumo_seat_limit_deactivate_path_chosen = 'appsumo_seat_limit_deactivate_path_chosen';
export const evt_appsumo_seat_limit_invite_cancelled = 'appsumo_seat_limit_invite_cancelled';
export const evt_appsumo_seat_limit_add_more_clicked = 'appsumo_seat_limit_add_more_clicked';
export const evt_appsumo_custom_field_limit_hit = 'appsumo_custom_field_limit_hit';
export const evt_appsumo_client_portal_gated_click = 'appsumo_client_portal_gated_click';
export const evt_appsumo_project_finance_gated_click = 'appsumo_project_finance_gated_click';
export const evt_appsumo_org_logo_change_gated_click = 'appsumo_org_logo_change_gated_click';
export const evt_appsumo_storage_add_more_clicked = 'appsumo_storage_add_more_clicked';
export const evt_appsumo_oversized_file_blocked = 'appsumo_oversized_file_blocked';
export const evt_appsumo_task_attachment_upgrade_link_clicked = 'appsumo_task_attachment_upgrade_link_clicked';
export const evt_appsumo_comment_attachment_file_replaced = 'appsumo_comment_attachment_file_replaced';
export const evt_appsumo_locked_history_view_clicked = 'appsumo_locked_history_view_clicked';

// Hosted MCP (AI assistants)
export const evt_mcp_settings_visit = 'mcp_settings_visit';
export const evt_mcp_server_url_copy = 'mcp_server_url_copy';
export const evt_mcp_setup_guide_open = 'mcp_setup_guide_open';
export const evt_mcp_setup_snippet_copy = 'mcp_setup_snippet_copy';
export const evt_mcp_example_prompt_copy = 'mcp_example_prompt_copy';
export const evt_mcp_setup_guide_client_select = 'mcp_setup_guide_client_select';
export const evt_mcp_install_link_click = 'mcp_install_link_click';
export const evt_mcp_connection_success = 'mcp_connection_success';
export const evt_mcp_troubleshooting_open = 'mcp_troubleshooting_open';
export const evt_mcp_connection_revoke = 'mcp_connection_revoke';
export const evt_mcp_authorize_page_visit = 'mcp_authorize_page_visit';
export const evt_mcp_authorize_approve = 'mcp_authorize_approve';
export const evt_mcp_authorize_deny = 'mcp_authorize_deny';
export const evt_mcp_authorize_billing_click = 'mcp_authorize_billing_click';

// Timesheet approvals. UX tracking only (cloud); product metrics come from timesheet_events.
export const evt_timesheets_enabled = 'timesheets_enabled';
export const evt_timesheet_submitted = 'timesheet_submitted';
export const evt_timesheet_approved = 'timesheet_approved';
export const evt_timesheet_rejected = 'timesheet_rejected';
export const evt_timesheet_reopened = 'timesheet_reopened';
export const evt_timesheet_reminder_sent = 'timesheet_reminder_sent';
export const evt_upgrade_prompt_shown = 'upgrade_prompt_shown';

// Docs
export const evt_docs_visit = 'docs_visit';
export const evt_docs_page_create = 'docs_page_create';
export const evt_docs_page_delete = 'docs_page_delete';
export const evt_docs_page_move = 'docs_page_move';
export const evt_docs_page_share_update = 'docs_page_share_update';
export const evt_docs_share_link_copy = 'docs_share_link_copy';
export const evt_docs_version_restore = 'docs_version_restore';
export const evt_docs_page_favorite = 'docs_page_favorite';

// Recurring tasks
export const evt_recurring_tasks_page_visit = 'recurring_tasks_page_visit';
export const evt_recurring_task_enable = 'recurring_task_enable';
export const evt_recurring_task_disable = 'recurring_task_disable';
export const evt_recurring_task_schedule_save = 'recurring_task_schedule_save';

// Time off & holidays
export const evt_time_off_create = 'time_off_create';
export const evt_time_off_update = 'time_off_update';
export const evt_time_off_delete = 'time_off_delete';
export const evt_holiday_create = 'holiday_create';
export const evt_holiday_update = 'holiday_update';
export const evt_holiday_delete = 'holiday_delete';

// Integrations (Slack, GitHub)
export const evt_integrations_settings_visit = 'integrations_settings_visit';
export const evt_integration_connect_click = 'integration_connect_click';
export const evt_integration_connect_success = 'integration_connect_success';
export const evt_integration_disconnect = 'integration_disconnect';
export const evt_slack_channel_add = 'slack_channel_add';
export const evt_slack_channel_remove = 'slack_channel_remove';
export const evt_github_repository_link = 'github_repository_link';
export const evt_github_repository_unlink = 'github_repository_unlink';
export const evt_github_issues_import = 'github_issues_import';
export const evt_github_branch_create = 'github_branch_create';
export const evt_github_status_automation_save = 'github_status_automation_save';

// Guest invites
export const evt_guest_invite_modal_open = 'guest_invite_modal_open';
export const evt_guest_invite_sent = 'guest_invite_sent';
export const evt_guest_members_page_visit = 'guest_members_page_visit';
export const evt_guest_member_remove = 'guest_member_remove';

// Advanced analytics & reports
export const evt_analytics_report_visit = 'analytics_report_visit';
export const evt_analytics_report_export = 'analytics_report_export';
export const evt_custom_report_template_save = 'custom_report_template_save';
export const evt_custom_report_template_delete = 'custom_report_template_delete';
export const evt_report_schedule_create = 'report_schedule_create';
export const evt_report_schedule_update = 'report_schedule_update';
export const evt_report_schedule_delete = 'report_schedule_delete';

// Saved views
export const evt_saved_view_create = 'saved_view_create';
export const evt_saved_view_apply = 'saved_view_apply';
export const evt_saved_view_delete = 'saved_view_delete';

// Software projects: backlog, sprints, releases
export const evt_project_backlog_visit = 'project_backlog_visit';
export const evt_project_sprints_visit = 'project_sprints_visit';
export const evt_project_releases_visit = 'project_releases_visit';
export const evt_sprint_create = 'sprint_create';
export const evt_sprint_start = 'sprint_start';
export const evt_sprint_complete = 'sprint_complete';
export const evt_release_create = 'release_create';

// Other recent features
export const evt_roadmap_export = 'roadmap_export';
export const evt_subtask_move = 'subtask_move';
export const evt_custom_field_create = 'custom_field_create';
export const evt_client_portal_client_deactivated = 'client_portal_client_deactivated';
export const evt_client_portal_client_restored = 'client_portal_client_restored';
export const evt_client_portal_message_reaction = 'client_portal_message_reaction';
export const evt_login_with_google_one_tap_success = 'login_with_google_one_tap_success';
