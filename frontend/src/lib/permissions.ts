import type { ExtraRole, User, WorkspaceState } from "./types";

type AccountRoles = Partial<Pick<User, "roles" | "extra_roles">>;
type AccountIdentity = AccountRoles & Pick<User, "role" | "is_platform_admin">;
type WorkspaceOwner = Pick<User, "owns_workspace"> & { id: string | number };
type ResearchGroup = Pick<WorkspaceState["research_group"], "owner_user_id">;

export function hasExtraRole(
  account: AccountRoles | null | undefined,
  role: ExtraRole,
) {
  return (account?.extra_roles ?? account?.roles)?.includes(role) ?? false;
}

export function hasAdminRole(account?: AccountRoles | null) {
  return hasExtraRole(account, "admin");
}

export function isStudentAdmin(account?: AccountIdentity | null) {
  return account?.role === "student" && hasAdminRole(account);
}

export function isTeacherPlatformAdmin(account?: AccountIdentity | null) {
  return (
    account?.role === "teacher" &&
    (account.is_platform_admin === 1 || account.is_platform_admin === true)
  );
}

export function isPlatformAdmin(account?: AccountIdentity | null) {
  return isTeacherPlatformAdmin(account) || isStudentAdmin(account);
}

export function canManageGroup(account?: AccountIdentity | null) {
  return account?.role === "teacher" || isStudentAdmin(account);
}

export function ownsWorkspace(
  account: WorkspaceOwner,
  researchGroup?: ResearchGroup,
) {
  return (
    !!account.owns_workspace ||
    (researchGroup?.owner_user_id != null &&
      String(researchGroup.owner_user_id) === String(account.id))
  );
}

export function isProtectedAccount(
  account: AccountIdentity & WorkspaceOwner,
  researchGroup?: ResearchGroup,
) {
  return (
    account.role === "teacher" ||
    !!account.is_platform_admin ||
    ownsWorkspace(account, researchGroup) ||
    hasAdminRole(account)
  );
}
