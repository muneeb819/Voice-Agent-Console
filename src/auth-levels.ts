/**
 * Numeric authorization levels for console accounts, modeled on VICIdial's own
 * numeric user-level system (User Level 1 through 9+): every role maps to a
 * fixed number, and every permission check is a comparison of numbers rather
 * than a list of role names. This keeps one rule everywhere it is enforced:
 * an actor may act on an account only at a strictly lower level than its own
 * (hierarchical dominance), and may grant a role only at or below one level
 * under its own (never its own level or higher, so no one can self-promote
 * or anoint a peer).
 *
 * Gaps in the numeric scale (2, 4, 6) are intentional and mirror VICIdial's
 * own level scale, leaving room for future intermediate tiers without a
 * renumbering.
 */

export type AuthRole = 'creator' | 'owner' | 'super_admin' | 'admin' | 'operator' | 'qa' | 'viewer';

export const ROLES: AuthRole[] = ['creator', 'owner', 'super_admin', 'admin', 'operator', 'qa', 'viewer'];

export const LEVELS: Record<AuthRole, number> = {
  creator: 10,
  owner: 9,
  super_admin: 8,
  admin: 7,
  operator: 5,
  qa: 3,
  viewer: 1,
};

/** Human-readable label for each role/level, for admin screens and logs. */
export const LEVEL_LABELS: Record<AuthRole, string> = {
  creator: 'Creator',
  owner: 'Owner',
  super_admin: 'Super Admin',
  admin: 'Admin',
  operator: 'Operations Manager',
  qa: 'Senior User / QA',
  viewer: 'Standard User',
};

export function isAuthRole(value: unknown): value is AuthRole {
  return typeof value === 'string' && (ROLES as string[]).includes(value);
}

/** Looks up a role's numeric level; an unrecognized role is treated as the least-privileged level. */
export function levelOf(role: unknown): number {
  return isAuthRole(role) ? LEVELS[role] : LEVELS.viewer;
}

/** Hierarchical dominance formula: true only when the actor strictly outranks the target. */
export function outranks(actorLevel: number, targetLevel: number): boolean {
  return actorLevel > targetLevel;
}

/** The highest level an actor may grant to anyone: one level under their own. */
export function maxAssignableLevel(actorLevel: number): number {
  return actorLevel - 1;
}

export function canAssignRole(actorLevel: number, requestedLevel: number): boolean {
  return requestedLevel <= maxAssignableLevel(actorLevel);
}

/**
 * Decides whether an actor may act on an account currently at targetLevel,
 * optionally changing its role to requestedRole.
 *
 * - A role change is checked against max-assignable-level only when it is an
 *   actual change (requestedRole !== currentRole): a no-op re-save of a role
 *   an account already holds is never treated as a self-escalation.
 * - Acting on one's own account (isSelf) is otherwise always allowed, since
 *   the escalation check above already covers the one way self-management
 *   could be abused (handing oneself a higher role).
 * - Acting on any other account requires outranking its current level.
 */
export function canManageAccount(opts: {
  actorLevel: number;
  isSelf: boolean;
  targetLevel: number;
  currentRole?: AuthRole;
  requestedRole?: AuthRole;
}): boolean {
  const { actorLevel, isSelf, targetLevel, currentRole, requestedRole } = opts;
  if (requestedRole && requestedRole !== currentRole) {
    if (!canAssignRole(actorLevel, levelOf(requestedRole))) return false;
  }
  if (isSelf) return true;
  return outranks(actorLevel, targetLevel);
}

/**
 * Minimum-level gate table for console API routes (one row per System
 * Action / Minimum Level / Permission Flag). `dominance: true` means the
 * actor must also outrank the specific target account, not just clear the
 * minimum level. Routes not listed here keep their existing per-route checks
 * in auth-guard.ts and server.ts; this table is the shared reference the
 * numeric levels above were designed against.
 */
export interface LevelGate {
  flag: string;
  minLevel: number;
  dominance?: boolean;
}

export const LEVEL_GATES = {
  'self.read': { flag: 'self.read', minLevel: LEVELS.viewer },
  'reports.team.read': { flag: 'reports.team.read', minLevel: LEVELS.operator },
  'users.write': { flag: 'users.write', minLevel: LEVELS.admin, dominance: true },
  'sessions.revoke': { flag: 'sessions.revoke', minLevel: LEVELS.admin, dominance: true },
  'devices.block': { flag: 'devices.block', minLevel: LEVELS.admin, dominance: true },
  'logs.audit.read': { flag: 'logs.audit.read', minLevel: LEVELS.admin },
  'roles.write': { flag: 'roles.write', minLevel: LEVELS.super_admin, dominance: true },
  'security.ip.write': { flag: 'security.ip.write', minLevel: LEVELS.super_admin },
  'admins.manage': { flag: 'admins.manage', minLevel: LEVELS.owner, dominance: true },
  'logs.audit.export': { flag: 'logs.audit.export', minLevel: LEVELS.owner },
  'tenant.ownership': { flag: 'tenant.ownership', minLevel: LEVELS.owner },
  'system.architect': { flag: 'system.architect', minLevel: LEVELS.creator },
  'system.lockdown': { flag: 'system.lockdown', minLevel: LEVELS.creator },
} as const satisfies Record<string, LevelGate>;

export type LevelGateName = keyof typeof LEVEL_GATES;

/** Whether a role alone clears a gate's minimum level (dominance against a specific target is checked separately, via canManageAccount). */
export function hasLevelFor(role: unknown, gateName: LevelGateName): boolean {
  const gate = LEVEL_GATES[gateName];
  return gate ? levelOf(role) >= gate.minLevel : false;
}

/**
 * The default per-user Boolean capability flags for a role, in the same
 * shape as the console's user permission record. A role's own flags can
 * still be fine-tuned per user on top of these defaults.
 */
export function defaultPermissionsFor(role: unknown): Record<string, boolean | number> {
  const level = levelOf(role);
  return {
    users_read: level >= LEVELS.admin,
    users_write: level >= LEVELS.admin,
    users_delete: level >= LEVELS.super_admin,
    roles_create_edit: level >= LEVELS.super_admin,
    max_assignable_level: maxAssignableLevel(level),
    force_logout_users: level >= LEVELS.admin,
    disable_devices: level >= LEVELS.admin,
    ip_rules_manage: level >= LEVELS.super_admin,
    audit_logs_read: level >= LEVELS.admin,
    audit_logs_export: level >= LEVELS.owner,
    system_lockdown: level >= LEVELS.creator,
  };
}
