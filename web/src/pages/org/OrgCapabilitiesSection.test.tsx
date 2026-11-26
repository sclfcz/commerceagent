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

const { OrgCapabilitiesSection } = await import('./OrgCapabilitiesSection');
import type { OrgCurrentContext } from '../../stores/org';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const actorRole = {
  id: 'role-admin',
  org_id: 'org-team',
  key: 'admin',
  name: '租户管理员',
  permissions: ['org.manage', 'org.members.manage', 'agent.edit'],
  capability_grants: ['skill:*', 'mcp:*'],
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
  member: null,
  role: actorRole,
  permissions: actorRole.permissions,
  available_permissions: actorRole.permissions,
  grantable_role_ids: [],
  capability_options: [],
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset();
  mocks.get.mockResolvedValue({ capabilities: [] });
});

async function renderSection() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<OrgCapabilitiesSection context={context} />);
  });
  await vi.waitFor(() =>
    expect(container?.textContent).toContain('还没有登记能力'),
  );
}

function refInput(): HTMLInputElement {
  return container!.querySelector<HTMLInputElement>('#org-capability-ref')!;
}

async function typeRef(value: string) {
  const input = refInput();
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function registerButton(): HTMLButtonElement {
  const button = Array.from(
    container!.querySelectorAll<HTMLButtonElement>('button'),
  ).find((candidate) => candidate.textContent?.trim() === '登记');
  expect(button).toBeDefined();
  return button!;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('organization capability registration', () => {
  test('rejects wildcards and ambiguous refs before calling the server', async () => {
    await renderSection();

    await typeRef('skill:*');
    expect(
      container!.querySelector('#org-capability-ref-error')?.textContent,
    ).toContain('通配符只用于岗位授予');
    expect(registerButton().disabled).toBe(true);

    await typeRef('mcp:orders');
    expect(
      container!.querySelector('#org-capability-ref-error')?.textContent,
    ).toContain('mcp:<system|user>:<id>');
    expect(registerButton().disabled).toBe(true);

    await act(async () => {
      registerButton().click();
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  test('derives the tool kind and posts a registered exact ref', async () => {
    mocks.post.mockResolvedValue({
      capability: {
        id: 'cap-1',
        org_id: 'org-team',
        kind: 'mcp_tool',
        ref: 'mcp:user:orders#refund',
        risk: 'read',
        status: 'active',
      },
      invalidated_runtime_jids: 0,
    });
    await renderSection();

    await typeRef('mcp:user:orders#refund');
    expect(container!.querySelector('#org-capability-ref-error')).toBeNull();
    expect(container!.textContent).toContain('识别为 MCP 工具');
    expect(container!.textContent).toContain('工具 refund');
    expect(registerButton().disabled).toBe(false);

    await act(async () => {
      registerButton().click();
    });

    await vi.waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    expect(mocks.post.mock.calls[0]).toEqual([
      '/api/orgs/org-team/capabilities',
      {
        kind: 'mcp_tool',
        ref: 'mcp:user:orders#refund',
        risk: 'read',
      },
    ]);
    await vi.waitFor(() =>
      expect(container!.textContent).toContain('mcp:user:orders#refund'),
    );
  });

  test('explains per-kind whitelist and tool-level blocking', async () => {
    await renderSection();
    expect(container!.textContent).toContain(
      '某类能力一旦登记了任意一项，该类中未登记的能力在运行时一律不可用',
    );
    expect(container!.textContent).toContain(
      '工具级登记只拦截“已登记但未授予”的工具',
    );
  });
});
