import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { OrgPage } from '../../src/pages/OrgPage';
import { UnifiedSidebar } from '../../src/components/layout/UnifiedSidebar';
import { useAuthStore, type UserPublic } from '../../src/stores/auth';
import { useBillingStore } from '../../src/stores/billing';
import { useChatStore } from '../../src/stores/chat';
import { useGroupsStore } from '../../src/stores/groups';
import {
  useOrgStore,
  type OrganizationPublic,
  type OrgCurrentContext,
  type OrgRolePublic,
} from '../../src/stores/org';
import '../../src/styles/globals.css';

/**
 * Organization UI harness.
 *
 * Team workspaces run Agent turns only inside containers and the production
 * server has no fake Runner hook, so the full "invite → chat → revoke a tool"
 * journey cannot be reproduced end-to-end here. This harness mounts the real
 * organization pages and sidebar with an organization context injected into
 * the stores; every write still goes through `page.route` mocks in the spec.
 */

const params = new URLSearchParams(window.location.search);
const roleKey = params.get('role') === 'operator' ? 'operator' : 'owner';
const view = params.get('view') === 'nav' ? 'nav' : 'org';
const section = params.get('section') || 'members';

const ALL_PERMISSIONS = [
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

const OPERATOR_PERMISSIONS = ['workspace.use', 'agent.use', 'usage.view'];

const org: OrganizationPublic = {
  id: 'org-team',
  name: '示例商家',
  owner_user_id: 'user-owner',
  status: 'active',
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
  is_personal: false,
};

const ownerRole: OrgRolePublic = {
  id: 'role-owner',
  org_id: org.id,
  key: 'owner',
  name: '店长',
  permissions: ALL_PERMISSIONS,
  capability_grants: ['skill:*', 'mcp:*'],
  version: 1,
  is_builtin: true,
};

const operatorRole: OrgRolePublic = {
  id: 'role-operator',
  org_id: org.id,
  key: 'custom-operator',
  name: '运营专员',
  permissions: ['workspace.use', 'agent.use'],
  capability_grants: ['skill:orders'],
  version: 3,
  is_builtin: false,
};

const role = roleKey === 'operator' ? operatorRole : ownerRole;

const context: OrgCurrentContext = {
  org,
  member: {
    org_id: org.id,
    user_id: roleKey === 'operator' ? 'user-operator' : 'user-owner',
    role_id: role.id,
    status: 'active',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
  },
  role,
  permissions: role.permissions,
  // The server lists every permission point; the sidebar only mirrors the
  // caller's held permissions above.
  available_permissions: ALL_PERMISSIONS,
  grantable_role_ids: ['role-operator'],
  capability_options: [
    { ref: 'skill:orders', kind: 'skill', risk: 'read' },
    { ref: 'mcp:user:orders', kind: 'mcp_server', risk: 'write' },
    { ref: 'mcp:user:orders#refund', kind: 'mcp_tool', risk: 'money' },
  ],
};

const user: UserPublic = {
  id: roleKey === 'operator' ? 'user-operator' : 'user-owner',
  username: roleKey,
  display_name: roleKey === 'operator' ? '客服小周' : '店主',
  role: 'member',
  status: 'active',
  permissions: [],
  must_change_password: false,
  disable_reason: null,
  notes: null,
  created_at: '2026-01-01T00:00:00.000Z',
  last_login_at: null,
  last_active_at: null,
  deleted_at: null,
  avatar_emoji: null,
  avatar_color: null,
  avatar_url: null,
  ai_name: null,
  ai_avatar_emoji: null,
  ai_avatar_color: null,
  ai_avatar_url: null,
  default_require_mention: false,
};

useAuthStore.setState({
  authenticated: true,
  user,
  initialized: true,
  checking: false,
});

useBillingStore.setState({ billingEnabled: false, billingStatusLoaded: true });

useChatStore.setState({
  groups: {},
  currentGroup: null,
  messages: {},
  waiting: {},
  hasMore: {},
  agents: {},
  activeAgentTab: {},
  agentMessages: {},
  agentWaiting: {},
  agentHasMore: {},
  followUps: {},
  loading: false,
  loadGroups: async () => undefined,
  loadAgents: async () => undefined,
});

useGroupsStore.setState({ runnerStates: {} });

useOrgStore.setState({
  orgs: [org],
  current: context,
  requestedOrgId: org.id,
  loading: false,
  error: null,
});

const rootElement = document.getElementById('root')!;
createRoot(rootElement).render(
  view === 'nav' ? (
    <MemoryRouter initialEntries={['/settings']}>
      <div className="h-screen bg-background">
        <UnifiedSidebar collapsed={false} onToggleCollapse={() => undefined} />
      </div>
    </MemoryRouter>
  ) : (
    <MemoryRouter initialEntries={[`/org/${section}`]}>
      <Routes>
        <Route path="/org/:section?" element={<OrgPage />} />
        <Route path="/chat" element={<div>chat</div>} />
      </Routes>
    </MemoryRouter>
  ),
);
