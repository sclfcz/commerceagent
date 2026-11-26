// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../api/client', () => ({
  api: {
    get: mocks.get,
    post: mocks.post,
    patch: mocks.patch,
    put: mocks.put,
    delete: mocks.delete,
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: vi.fn(),
  },
}));

const { OrgRolesSection } = await import('./OrgRolesSection');
import type { OrgCurrentContext, OrgRolePublic } from '../../stores/org';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ACTOR_PERMISSIONS = [
  'org.manage',
  'org.members.manage',
  'workspace.use',
  'agent.use',
  'agent.edit',
  'usage.view',
];

const operatorRole: OrgRolePublic = {
  id: 'role-operator',
  org_id: 'org-team',
  key: 'custom-operator',
  name: '运营专员',
  permissions: ['workspace.use', 'agent.use'],
  capability_grants: ['skill:orders'],
  version: 3,
  is_builtin: false,
};

const actorRole: OrgRolePublic = {
  id: 'role-admin',
  org_id: 'org-team',
  key: 'admin',
  name: '租户管理员',
  permissions: ACTOR_PERMISSIONS,
  capability_grants: ['skill:*'],
  version: 1,
  is_builtin: true,
};

const context: OrgCurrentContext = {
  org: {
    id: 'org-team',
    name: '示例商家',
    owner_user_id: 'user-owner',
    status: 'active',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    is_personal: false,
  },
  member: {
    org_id: 'org-team',
    user_id: 'user-admin',
    role_id: 'role-admin',
    status: 'active',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
  },
  role: actorRole,
  permissions: ACTOR_PERMISSIONS,
  // The server lists every permission point; the actor holds only a subset.
  available_permissions: [...ACTOR_PERMISSIONS, 'org.billing.manage'],
  grantable_role_ids: ['role-operator'],
  capability_options: [{ ref: 'skill:orders', kind: 'skill', risk: 'read' }],
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  mocks.get.mockReset();
  mocks.patch.mockReset();
  mocks.put.mockReset();
  mocks.post.mockReset();
  mocks.delete.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
});

async function renderSection() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<OrgRolesSection context={context} />);
  });
  await vi.waitFor(() => expect(container?.textContent).toContain('运营专员'));
}

function buttonWithText(text: string): HTMLButtonElement {
  const button = Array.from(
    container!.querySelectorAll<HTMLButtonElement>('button'),
  ).find((candidate) => candidate.textContent?.trim() === text);
  expect(button).toBeDefined();
  return button!;
}

function checkbox(label: string): HTMLButtonElement {
  const element = container!.querySelector<HTMLButtonElement>(
    `[role="checkbox"][aria-label="${label}"]`,
  );
  expect(element).not.toBeNull();
  return element!;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('organization role permission editor', () => {
  test('saves a permission toggle and echoes the server result', async () => {
    mocks.get.mockResolvedValue({ roles: [operatorRole, actorRole] });
    mocks.patch.mockResolvedValue({
      role: {
        ...operatorRole,
        version: 4,
        // The server canonicalizes the set; the editor must show its value,
        // not the local draft.
        permissions: ['agent.edit', 'agent.use', 'workspace.use', 'usage.view'],
      },
    });

    await renderSection();

    expect(checkbox('编辑智能体').getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      checkbox('编辑智能体').click();
    });
    expect(checkbox('编辑智能体').getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      buttonWithText('保存岗位').click();
    });

    await vi.waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const [url, body] = mocks.patch.mock.calls[0] as [
      string,
      { permissions: string[] },
    ];
    expect(url).toBe('/api/orgs/org-team/roles/role-operator');
    expect(body.permissions).toContain('agent.edit');
    expect(mocks.put).not.toHaveBeenCalled();

    // `usage.view` came only from the server response.
    await vi.waitFor(() =>
      expect(checkbox('查看用量数据').getAttribute('aria-checked')).toBe(
        'true',
      ),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith('岗位已保存');
  });

  test('does not offer permissions the actor does not hold', async () => {
    mocks.get.mockResolvedValue({ roles: [operatorRole, actorRole] });
    await renderSection();

    // `org.billing.manage` is outside the actor's permission set.
    expect(checkbox('管理账单').hasAttribute('disabled')).toBe(true);
    expect(mocks.patch).not.toHaveBeenCalled();
  });
});
