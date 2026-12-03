"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.LEVEL_GATES = exports.LEVEL_LABELS = exports.LEVELS = exports.ROLES = void 0;
exports.isAuthRole = isAuthRole;
exports.levelOf = levelOf;
exports.outranks = outranks;
exports.maxAssignableLevel = maxAssignableLevel;
exports.canAssignRole = canAssignRole;
exports.canManageAccount = canManageAccount;
exports.hasLevelFor = hasLevelFor;
exports.defaultPermissionsFor = defaultPermissionsFor;
exports.ROLES = ['creator', 'owner', 'super_admin', 'admin', 'operator', 'qa', 'viewer'];
exports.LEVELS = {
    creator: 10,
    owner: 9,
    super_admin: 8,
    admin: 7,
    operator: 5,
    qa: 3,
    viewer: 1,
};
/** Human-readable label for each role/level, for admin screens and logs. */
exports.LEVEL_LABELS = {
    creator: 'Creator',
    owner: 'Owner',
    super_admin: 'Super Admin',
    admin: 'Admin',
    operator: 'Operations Manager',
    qa: 'Senior User / QA',
    viewer: 'Standard User',
};
function isAuthRole(value) {
    return typeof value === 'string' && exports.ROLES.includes(value);
}
/** Looks up a role's numeric level; an unrecognized role is treated as the least-privileged level. */
function levelOf(role) {
    return isAuthRole(role) ? exports.LEVELS[role] : exports.LEVELS.viewer;
}
/** Hierarchical dominance formula: true only when the actor strictly outranks the target. */
function outranks(actorLevel, targetLevel) {
    return actorLevel > targetLevel;
}
/** The highest level an actor may grant to anyone: one level under their own. */
function maxAssignableLevel(actorLevel) {
    return actorLevel - 1;
}
function canAssignRole(actorLevel, requestedLevel) {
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
function canManageAccount(opts) {
    const { actorLevel, isSelf, targetLevel, currentRole, requestedRole } = opts;
    if (requestedRole && requestedRole !== currentRole) {
        if (!canAssignRole(actorLevel, levelOf(requestedRole)))
            return false;
    }
    if (isSelf)
        return true;
    return outranks(actorLevel, targetLevel);
}
exports.LEVEL_GATES = {
    'self.read': { flag: 'self.read', minLevel: exports.LEVELS.viewer },
    'reports.team.read': { flag: 'reports.team.read', minLevel: exports.LEVELS.operator },
    'users.write': { flag: 'users.write', minLevel: exports.LEVELS.admin, dominance: true },
    'sessions.revoke': { flag: 'sessions.revoke', minLevel: exports.LEVELS.admin, dominance: true },
    'devices.block': { flag: 'devices.block', minLevel: exports.LEVELS.admin, dominance: true },
    'logs.audit.read': { flag: 'logs.audit.read', minLevel: exports.LEVELS.admin },
    'roles.write': { flag: 'roles.write', minLevel: exports.LEVELS.super_admin, dominance: true },
    'security.ip.write': { flag: 'security.ip.write', minLevel: exports.LEVELS.super_admin },
    'admins.manage': { flag: 'admins.manage', minLevel: exports.LEVELS.owner, dominance: true },
    'logs.audit.export': { flag: 'logs.audit.export', minLevel: exports.LEVELS.owner },
    'tenant.ownership': { flag: 'tenant.ownership', minLevel: exports.LEVELS.owner },
    'system.architect': { flag: 'system.architect', minLevel: exports.LEVELS.creator },
    'system.lockdown': { flag: 'system.lockdown', minLevel: exports.LEVELS.creator },
};
/** Whether a role alone clears a gate's minimum level (dominance against a specific target is checked separately, via canManageAccount). */
function hasLevelFor(role, gateName) {
    const gate = exports.LEVEL_GATES[gateName];
    return gate ? levelOf(role) >= gate.minLevel : false;
}
/**
 * The default per-user Boolean capability flags for a role, in the same
 * shape as the console's user permission record. A role's own flags can
 * still be fine-tuned per user on top of these defaults.
 */
function defaultPermissionsFor(role) {
    const level = levelOf(role);
    return {
        users_read: level >= exports.LEVELS.admin,
        users_write: level >= exports.LEVELS.admin,
        users_delete: level >= exports.LEVELS.super_admin,
        roles_create_edit: level >= exports.LEVELS.super_admin,
        max_assignable_level: maxAssignableLevel(level),
        force_logout_users: level >= exports.LEVELS.admin,
        disable_devices: level >= exports.LEVELS.admin,
        ip_rules_manage: level >= exports.LEVELS.super_admin,
        audit_logs_read: level >= exports.LEVELS.admin,
        audit_logs_export: level >= exports.LEVELS.owner,
        system_lockdown: level >= exports.LEVELS.creator,
    };
}
