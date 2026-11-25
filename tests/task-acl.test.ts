import { describe, expect, test, vi } from 'vitest';
import {
  canIpcActorAccessGroup,
  canIpcActorManageTask,
  type TaskAclActor,
  type TaskAclDeps,
} from '../src/task-acl.js';
import type { RegisteredGroup } from '../src/types.js';

function group(
  folder: string,
  overrides: Partial<RegisteredGroup> = {},
): RegisteredGroup {
  return {
    name: folder,
    folder,
    added_at: new Date(0).toISOString(),
    ...overrides,
  };
}

const ADMIN: TaskAclActor = { id: 'u-admin', role: 'admin', status: 'active' };
const MEMBER: TaskAclActor = {
  id: 'u-member',
  role: 'member',
  status: 'active',
};

/**
 * Ownership-only `canAccessGroup`, matching src/web-context.ts: no admin
 * bypass. The point of these tests is that the IPC surface must not reintroduce
 * one on top of it.
 */
function ownershipOnlyCanAccessGroup(
  user: { id: string },
  g: RegisteredGroup & { jid: string },
): boolean {
  return g.created_by === user.id;
}

function deps(
  groups: Record<string, RegisteredGroup>,
  actor: TaskAclActor | undefined,
): TaskAclDeps {
  return {
    lookupGroup: (jid) => groups[jid],
    resolveActor: () => actor,
    canAccessGroup: ownershipOnlyCanAccessGroup,
    canManageTask: () => false,
  };
}

describe('canIpcActorAccessGroup', () => {
  test('does not grant access from the folder alone without an actor', () => {
    const groups = { 'web:mine': group('mine') };
    expect(
      canIpcActorAccessGroup('mine', 'web:mine', deps(groups, undefined)),
    ).toBe(false);
  });

  test('allows the own workspace folder when its owner resolves', () => {
    const groups = { 'web:mine': group('mine', { created_by: 'u-member' }) };
    expect(
      canIpcActorAccessGroup('mine', 'web:mine', deps(groups, MEMBER)),
    ).toBe(true);
  });

  test('allows another workspace owned by the same user', () => {
    const groups = {
      'web:other': group('other', { created_by: 'u-member' }),
    };
    expect(
      canIpcActorAccessGroup('mine', 'web:other', deps(groups, MEMBER)),
    ).toBe(true);
  });

  test('denies a workspace owned by a different user even for an admin actor', () => {
    // Regression guard: admin home used to bypass this check entirely, which
    // let an LLM-driven admin workspace plant schedules in other tenants.
    const groups = {
      'web:victim': group('victim', { created_by: 'u-victim' }),
    };
    expect(
      canIpcActorAccessGroup('adminhome', 'web:victim', deps(groups, ADMIN)),
    ).toBe(false);
  });

  test('denies an unregistered target', () => {
    expect(canIpcActorAccessGroup('mine', 'web:ghost', deps({}, ADMIN))).toBe(
      false,
    );
  });

  test('denies when the workspace owner cannot be resolved', () => {
    const groups = { 'web:other': group('other', { created_by: 'u-member' }) };
    expect(
      canIpcActorAccessGroup('mine', 'web:other', deps(groups, undefined)),
    ).toBe(false);
  });

  test('denies a disabled owner', () => {
    const groups = { 'web:other': group('other', { created_by: 'u-member' }) };
    const disabled: TaskAclActor = { ...MEMBER, status: 'disabled' };
    expect(
      canIpcActorAccessGroup('mine', 'web:other', deps(groups, disabled)),
    ).toBe(false);
  });
});

describe('canIpcActorManageTask', () => {
  const task = (group_folder: string, chat_jid: string) => ({
    group_folder,
    chat_jid,
  });

  test('does not grant task control from the folder without an actor', () => {
    expect(
      canIpcActorManageTask(task('mine', 'feishu:oc_x'), deps({}, undefined)),
    ).toBe(false);
  });

  test('delegates an existing task to the task.manage scope', () => {
    const canManageTask = vi.fn(() => true);
    const groups = {
      'feishu:oc_other': group('other', { created_by: 'u-member' }),
    };
    const bound = task('other', 'feishu:oc_other');
    expect(
      canIpcActorManageTask(bound, {
        ...deps(groups, MEMBER),
        canManageTask,
      }),
    ).toBe(true);
    expect(canManageTask).toHaveBeenCalledWith(MEMBER, bound);
  });

  test('denies another tenant task even for an admin actor', () => {
    const canManageTask = vi.fn(() => false);
    const victim = task('victim', 'feishu:oc_victim');
    expect(
      canIpcActorManageTask(victim, {
        ...deps({}, ADMIN),
        canManageTask,
      }),
    ).toBe(false);
    expect(canManageTask).toHaveBeenCalledWith(ADMIN, victim);
  });

  test('denies a disabled actor before consulting task.manage', () => {
    const canManageTask = vi.fn(() => true);
    const disabled: TaskAclActor = { ...MEMBER, status: 'disabled' };
    expect(
      canIpcActorManageTask(task('mine', 'feishu:oc_x'), {
        ...deps({}, disabled),
        canManageTask,
      }),
    ).toBe(false);
    expect(canManageTask).not.toHaveBeenCalled();
  });
});
