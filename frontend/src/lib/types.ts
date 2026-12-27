export type Entity = { id: string; [key: string]: any };
export type ExtraRole = "finance" | "admin";
export interface User extends Entity {
  name: string;
  username: string;
  role: "teacher" | "student";
  roles: string[];
  extra_roles?: ExtraRole[];
  group_id: number;
  force_password: number | boolean;
  active?: number | boolean;
  created_at?: string;
  is_platform_admin?: number | boolean;
  owns_workspace?: number | boolean;
}
export interface Session {
  user: User | null;
  csrf: string | null;
}
export interface Attachment extends Entity {
  filename: string;
  mime_type?: string;
  size: number;
}
export interface ReportTask extends Entity {
  title: string;
  origin_report_id?: string;
  continuation_note?: string;
  source?: string;
  note: string;
  status: string;
  progress: number;
  previous_progress: number;
  images: Attachment[];
}
export interface Report extends Entity {
  member: string;
  week: number;
  report_year: number;
  week_start: string;
  week_end?: string;
  source_report_id?: string;
  source_week_start?: string;
  source_week_end?: string;
  summary: string;
  next: string;
  blocker: string;
  comment: string;
  student_reply?: string;
  student_replied_at?: string;
  teacher_seen_reply?: boolean;
  resubmitted_at?: string;
  status: string;
  owner_id?: number | null;
  _member_user_id?: number | null;
  _can_edit?: boolean;
  revision_requested?: boolean;
  revision_required?: boolean;
  feedback_status?: "needs_revision" | "reviewed" | "pending";
  revision_due_at?: string | null;
  task_progress: ReportTask[];
  next_tasks: Entity[];
  attachments: Attachment[];
}
export interface ReportScheduleConfig {
  paused: boolean;
  pause_note: string;
  open_day: number;
  open_time: string;
  close_day: number;
  close_time: string;
  override: {
    week_start: string;
    opens_at: string;
    closes_at: string;
  } | null;
}
export interface ReportScheduleOverrideTarget {
  week_start: string;
  week_end: string;
  report_year: number;
  week: number;
  opens_at: string;
  closes_at: string;
  default_opens_at: string;
  default_closes_at: string;
  max_closes_at: string;
  status: "open" | "closed" | "upcoming";
  override_active: boolean;
  recommended: boolean;
}
export interface ReportingWindow {
  week: number;
  report_year: number;
  week_start: string;
  week_end: string;
  opens_at: string;
  closes_at: string;
  server_now: string;
  is_open: boolean;
  numbering: string;
  paused?: boolean;
  pause_note?: string;
  rule_label?: string;
  is_custom?: boolean;
  override_active?: boolean;
  config?: ReportScheduleConfig;
  override_targets?: ReportScheduleOverrideTarget[];
}
export type ReleaseNoteAudience = "admin" | "student" | "all";
export type ReleaseNoteStatus = "draft" | "published";

export interface ReleaseNote {
  id: number;
  version: string;
  title: string;
  content: string;
  audience: ReleaseNoteAudience;
  published_at: string | null;
}

export interface PlatformReleaseNote extends ReleaseNote {
  status: ReleaseNoteStatus;
  read_count: number;
  target_count: number;
}

export interface WorkspaceState {
  release_notes?: ReleaseNote[];
  unread_release_notes?: ReleaseNote[];
  compute_platform?: {
    enabled: boolean;
    access_level: "admin" | "member" | "readonly";
    label: string;
  };
  user: User;
  research_group: Entity & { owner_user_id?: number | string | null };
  reports: Report[];
  members: Entity[];
  member_group_options?: string[];
  projects: Entity[];
  outputs: Entity[];
  output_member_groups?: Record<string, string>;
  events: Entity[];
  announcements: Entity[];
  todos: Entity[];
  literature: Entity[];
  resource_projects: Entity[];
  conference_watches: Entity[];
  accounts?: User[];
  teacher_registrations?: TeacherRegistration[];
  platform_teachers?: PlatformTeacher[];
  report_schedule: ReportingWindow;
  [key: string]: any;
}
export type Page =
  | "dashboard"
  | "workbench"
  | "reports"
  | "report-editor"
  | "outputs"
  | "members"
  | "projects"
  | "literature"
  | "finance"
  | "conferences"
  | "announcements"
  | "events"
  | "planner"
  | "accounts"
  | "settings"
  | "platform-admin";

export interface TeacherRegistration {
  id: number;
  name: string;
  username: string;
  institution: string;
  group_name: string;
  email: string;
  status: "pending" | "approved" | "rejected";
  created_at: string;
}

export interface PlatformTeacher {
  id: number;
  name: string;
  username: string;
  group_name: string | null;
  active: number | boolean;
  is_platform_admin: number | boolean;
  created_at: string;
}

export interface PlatformOverview {
  can_manage_teachers?: boolean;
  service: {
    python_version: string;
    sqlite_version: string;
    started_at: string;
    server_now: string;
  };
  storage: {
    db_size: number;
    wal_size: number;
    shm_size: number;
    integrity: string;
    attachments_count: number;
    attachments_bytes: number;
    disk_free_bytes: number;
    disk_total_bytes: number;
  };
  metrics: {
    workspaces: number;
    total_users: number;
    active_users: number;
    active_teachers: number;
    active_students: number;
    active_sessions: number;
    pending_teacher_registrations: number;
    pending_student_registrations: number;
    pending_output_claims: number;
  };
  workspaces: {
    id: number;
    name: string;
    workspace_label: string;
    owner_user_id: number | null;
    owner_name: string;
    owner_username: string;
    active_users: number;
    teacher_count: number;
    student_count: number;
    created_at: string;
  }[];
  config: {
    cookie_secure: boolean;
    trust_proxy: boolean;
    admin_contact_email: string;
    smtp_configured: boolean;
    smtp_host: string;
    backup_dir: string;
    backup_dir_exists: boolean;
  };
}

export interface PlatformSessionItem {
  session_id: string;
  user_id: number;
  username: string;
  name: string;
  role: "teacher" | "student";
  is_platform_admin: boolean;
  is_admin_role?: boolean;
  protected?: boolean;
  client_ip: string;
  user_agent: string;
  device_summary: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface PlatformAuditLogItem {
  id: number;
  user_id: number | null;
  actor_username: string;
  actor_name: string;
  category: string;
  category_label: string;
  action: string;
  target: string;
  group_id: number | null;
  workspace_name: string;
  client_ip: string;
  created_at: string;
}

export interface PlatformAuditLogResponse {
  items: PlatformAuditLogItem[];
  total: number;
  page: number;
  page_size: number;
  categories: { value: string; label: string }[];
  actions: string[];
  truncated?: boolean;
}

export interface PendingOutputClaim {
  output_id: string;
  title: string;
  type: string;
  year: string | number;
  responsible: string;
  group_id: number;
  group_name: string;
  workspace_label: string;
  student_name: string;
  expected_owner_id: number;
  current_owner_id: number | null;
  current_owner_name: string;
  current_owner_username: string;
}

export interface PendingOutputsResponse {
  items: PendingOutputClaim[];
  candidates_by_group: Record<
    string,
    { id: number; username: string; name: string }[]
  >;
}

export interface PlatformBackupItem {
  id: string;
  kind: "daily" | "manual" | "legacy";
  kind_label: string;
  name: string;
  created_at: string;
  db_size: number;
  attachments_size: number;
  has_attachments: boolean;
  integrity: string;
}
