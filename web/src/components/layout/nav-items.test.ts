import { describe, expect, test } from 'vitest';
import { baseNavItems, filterNavItems } from './nav-items';

// Mirrors the builtin roles in `src/org-store.ts`; the sidebar only mirrors
// what `/api/orgs/current` reports, so these tests pin the display rule.
const OWNER_OR_ADMIN = [
  'org.manage',
  'org.members.manage',
  'org.billing.view',
  'org.billing.manage',
  'workspace.create',
  'workspace.edit',
  'workspace.delete',
  'agent.edit',
  'agent.publish',
  'channel.manage',
  'task.manage',
  'memory.manage',
  'usage.view',
  'workspace.use',
  'agent.use',
];

const OPERATOR = ['workspace.use', 'agent.use', 'usage.view'];
const SUPPORT = ['workspace.use', 'agent.use'];

function paths(permissions: string[] | undefined): string[] {
  return filterNavItems(false, permissions).map((item) => item.path);
}

describe('organization-aware navigation', () => {
  test('owner and admin see agent editing and organization configuration', () => {
    const visible = paths(OWNER_OR_ADMIN);
    expect(visible).toContain('/org');
    expect(visible).toContain('/agent-profiles');
    expect(visible).toContain('/usage');
  });

  test('operator and support cannot see agent or organization entries', () => {
    for (const permissions of [OPERATOR, SUPPORT]) {
      const visible = paths(permissions);
      expect(visible).not.toContain('/org');
      expect(visible).not.toContain('/agent-profiles');
      expect(visible).toContain('/chat');
    }
    expect(paths(OPERATOR)).toContain('/usage');
    expect(paths(SUPPORT)).not.toContain('/usage');
  });

  test('organization-gated entries stay hidden until the context loads', () => {
    const visible = paths(undefined);
    const gated = baseNavItems.filter(
      (item) => (item.requiresAnyOrgPermission?.length ?? 0) > 0,
    );
    expect(gated.length).toBeGreaterThan(0);
    for (const item of gated) expect(visible).not.toContain(item.path);
    expect(visible).toContain('/chat');
  });

  test('billing entry still follows the billing switch', () => {
    expect(
      filterNavItems(true, OWNER_OR_ADMIN).map((item) => item.path),
    ).toContain('/billing');
    expect(paths(OWNER_OR_ADMIN)).not.toContain('/billing');
  });
});
