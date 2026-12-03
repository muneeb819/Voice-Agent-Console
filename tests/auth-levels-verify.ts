import assert from 'node:assert/strict';
import {
  AuthRole,
  LEVELS,
  LEVEL_GATES,
  ROLES,
  canAssignRole,
  canManageAccount,
  defaultPermissionsFor,
  hasLevelFor,
  isAuthRole,
  levelOf,
  maxAssignableLevel,
  outranks,
} from '../src/auth-levels';

function run(): void {
  // ---- the numeric scale itself -------------------------------------------
  assert.deepEqual(ROLES, ['creator', 'owner', 'super_admin', 'admin', 'operator', 'qa', 'viewer']);
  assert.deepEqual(LEVELS, { creator: 10, owner: 9, super_admin: 8, admin: 7, operator: 5, qa: 3, viewer: 1 });
  // Every level is distinct and strictly ordered the same as the role list, so there is
  // exactly one dominance order and no two roles can ever tie.
  const levels = ROLES.map((r) => LEVELS[r]);
  assert.deepEqual(levels, [...levels].sort((a, b) => b - a), 'levels fall in the same order as ROLES');
  assert.equal(new Set(levels).size, levels.length, 'no two roles share a level');

  assert.ok(isAuthRole('owner') && isAuthRole('creator') && isAuthRole('super_admin'));
  assert.ok(!isAuthRole('astronaut') && !isAuthRole(undefined) && !isAuthRole(42));
  assert.equal(levelOf('owner'), 9);
  assert.equal(levelOf('astronaut'), LEVELS.viewer, 'an unrecognized role is treated as least-privileged');
  assert.equal(levelOf(undefined), LEVELS.viewer);
  console.log('✓ Numeric scale: 7 distinct, strictly ordered levels; unknown roles default to viewer');

  // ---- dominance formula and max-assignable-level -------------------------
  assert.equal(outranks(9, 7), true);
  assert.equal(outranks(7, 7), false, 'equal levels never dominate one another');
  assert.equal(outranks(7, 9), false);
  assert.equal(maxAssignableLevel(9), 8);
  assert.equal(maxAssignableLevel(1), 0);
  assert.equal(canAssignRole(9, 8), true, 'owner may grant super_admin (one level under their own)');
  assert.equal(canAssignRole(9, 9), false, 'owner may not grant their own level');
  assert.equal(canAssignRole(8, 7), true, 'super_admin may grant admin');
  assert.equal(canAssignRole(8, 8), false, 'super_admin may not grant another super_admin');
  console.log('✓ Actor_Level > Target_Level dominance; max assignable level is always one under the actor\'s own');

  // ---- canManageAccount: the rule actually enforced on /api/users/:id/* ---
  // Owner (9) manages an Admin (7): simple dominance, no role change.
  assert.equal(canManageAccount({ actorLevel: 9, isSelf: false, targetLevel: 7 }), true);
  // Admin (7) may not touch another Admin (7): equal level is never dominated.
  assert.equal(canManageAccount({ actorLevel: 7, isSelf: false, targetLevel: 7 }), false);
  // Admin (7) may not touch an Owner (9) or Super Admin (8).
  assert.equal(canManageAccount({ actorLevel: 7, isSelf: false, targetLevel: 9 }), false);
  assert.equal(canManageAccount({ actorLevel: 7, isSelf: false, targetLevel: 8 }), false);
  // Super Admin (8) manages Admin/Operator/QA/Viewer, never Owner or another Super Admin.
  for (const targetLevel of [7, 5, 3, 1]) assert.equal(canManageAccount({ actorLevel: 8, isSelf: false, targetLevel }), true);
  assert.equal(canManageAccount({ actorLevel: 8, isSelf: false, targetLevel: 9 }), false);
  assert.equal(canManageAccount({ actorLevel: 8, isSelf: false, targetLevel: 8 }), false);
  // A self no-op role "change" (role unchanged) is never an escalation, even at the top.
  assert.equal(
    canManageAccount({ actorLevel: 9, isSelf: true, targetLevel: 9, currentRole: 'owner', requestedRole: 'owner' }),
    true,
    'owner re-saving their own role as owner is a no-op, not a self-escalation'
  );
  // Admin granting itself ownership: a real change, above max-assignable-level (6), is blocked.
  assert.equal(
    canManageAccount({ actorLevel: 7, isSelf: true, targetLevel: 7, currentRole: 'admin', requestedRole: 'owner' }),
    false,
    'admin cannot grant itself ownership'
  );
  // Owner demoting another account's role to something it is already entitled to grant.
  assert.equal(
    canManageAccount({ actorLevel: 9, isSelf: false, targetLevel: 5, currentRole: 'operator', requestedRole: 'viewer' }),
    true
  );
  // Super Admin may not create a Creator or another Super Admin via a role change, even on a lower target.
  assert.equal(
    canManageAccount({ actorLevel: 8, isSelf: false, targetLevel: 5, currentRole: 'operator', requestedRole: 'super_admin' }),
    false
  );
  assert.equal(
    canManageAccount({ actorLevel: 8, isSelf: false, targetLevel: 5, currentRole: 'operator', requestedRole: 'admin' }),
    true,
    'super_admin may still promote a lower account up to admin (one level under its own)'
  );
  console.log('✓ canManageAccount: dominance for targets, escalation-only check for self, no-op role saves always pass');

  // ---- level gate table -----------------------------------------------------
  assert.equal(hasLevelFor('viewer', 'self.read'), true);
  assert.equal(hasLevelFor('operator', 'reports.team.read'), true);
  assert.equal(hasLevelFor('qa', 'reports.team.read'), false, 'QA (level 3) is below the Operations Manager gate');
  assert.equal(hasLevelFor('admin', 'users.write'), true);
  assert.equal(hasLevelFor('operator', 'users.write'), false);
  assert.equal(hasLevelFor('super_admin', 'roles.write'), true);
  assert.equal(hasLevelFor('admin', 'roles.write'), false, 'Admin (level 7) is below the Super Admin gate for creating roles');
  assert.equal(hasLevelFor('owner', 'admins.manage'), true);
  assert.equal(hasLevelFor('super_admin', 'admins.manage'), false);
  assert.equal(hasLevelFor('creator', 'system.architect'), true);
  assert.equal(hasLevelFor('owner', 'system.architect'), false, 'Owner cannot reach Creator-only system architecture actions');
  assert.ok(LEVEL_GATES['users.write'].dominance, 'users.write also requires outranking the specific target account');
  console.log('✓ Per-module minimum-level gate table matches the documented thresholds');

  // ---- default permission flags ---------------------------------------------
  const superAdminPerms = defaultPermissionsFor('super_admin' as AuthRole);
  assert.equal(superAdminPerms.max_assignable_level, 7, "super_admin's max assignable level is one under its own (8 - 1)");
  assert.equal(superAdminPerms.users_delete, true);
  assert.equal(superAdminPerms.audit_logs_export, false, 'only Owner and above may export audit logs');
  const viewerPerms = defaultPermissionsFor('viewer' as AuthRole);
  assert.equal(viewerPerms.users_read, false);
  assert.equal(viewerPerms.max_assignable_level, 0);
  console.log('✓ Default permission flags follow the same numeric thresholds as the gate table');
}

try {
  run();
} catch (error) {
  console.error('auth-levels verification FAILED:', error);
  process.exitCode = 1;
}
