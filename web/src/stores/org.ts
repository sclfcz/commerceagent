import { create } from 'zustand';
import { api } from '../api/client';

/**
 * Current organization context for the web UI.
 *
 * The selected organization is sent to every organization-scoped request as
 * `?orgId=` — the same transport the server resolves with
 * `getOrgIdForRequest`. The server is the only authority: this store only
 * mirrors the caller's role so entries and controls can be shown or hidden.
 */

export const ORG_CURRENT_STORAGE_KEY = 'commerceagent.currentOrgId';

export interface OrganizationPublic {
  id: string;
  name: string;
  owner_user_id: string;
  status: string;
  created_at: string;
  updated_at: string;
  is_personal: boolean;
}

export interface OrgRolePublic {
  id: string;
  org_id: string;
  key: string;
  name: string;
  permissions: string[];
  capability_grants: string[];
  version: number;
  is_builtin: boolean;
}

export interface OrgMemberRow {
  org_id: string;
  user_id: string;
  role_id: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface OrgMemberDetail extends OrgMemberRow {
  username: string;
  display_name: string;
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
  user_status: string;
  role_key: string;
  role_name: string;
}

export type OrgCapabilityKind = 'mcp_server' | 'mcp_tool' | 'skill';
export type OrgCapabilityRisk = 'read' | 'write' | 'money';
export type OrgCapabilityStatus = 'active' | 'disabled';

export interface OrgCapability {
  id: string;
  org_id: string;
  kind: OrgCapabilityKind;
  ref: string;
  risk: OrgCapabilityRisk;
  status: OrgCapabilityStatus;
}

export interface OrgCapabilityOption {
  ref: string;
  kind: OrgCapabilityKind;
  risk: OrgCapabilityRisk;
}

export interface OrgCurrentContext {
  org: OrganizationPublic;
  member: OrgMemberRow | null;
  role: OrgRolePublic | null;
  permissions: string[];
  available_permissions: string[];
  grantable_role_ids: string[];
  capability_options: OrgCapabilityOption[];
}

interface OrgState {
  /** Organizations the caller actively belongs to, personal first. */
  orgs: OrganizationPublic[];
  /** Context of the selected organization (or the personal default). */
  current: OrgCurrentContext | null;
  /** Stored `?orgId=` selection; null means the personal default. */
  requestedOrgId: string | null;
  loading: boolean;
  error: string | null;
  loadOrgs: () => Promise<void>;
  loadCurrent: () => Promise<void>;
  switchOrg: (orgId: string | null) => Promise<void>;
  reset: () => void;
  hasPermission: (permission: string) => boolean;
}

function readStoredOrgId(): string | null {
  try {
    return window.localStorage.getItem(ORG_CURRENT_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function writeStoredOrgId(orgId: string | null): void {
  try {
    if (orgId) window.localStorage.setItem(ORG_CURRENT_STORAGE_KEY, orgId);
    else window.localStorage.removeItem(ORG_CURRENT_STORAGE_KEY);
  } catch {
    // Private browsing without storage keeps the in-memory selection only.
  }
}

export function orgScopedQuery(orgId: string | null): string {
  return orgId ? `?orgId=${encodeURIComponent(orgId)}` : '';
}

function isStatus(err: unknown, status: number): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    Number((err as { status?: unknown }).status) === status
  );
}

export const useOrgStore = create<OrgState>((set, get) => ({
  orgs: [],
  current: null,
  requestedOrgId: readStoredOrgId(),
  loading: false,
  error: null,

  loadOrgs: async () => {
    try {
      const data = await api.get<{ orgs: OrganizationPublic[] }>('/api/orgs');
      set({ orgs: data.orgs });
      // A stored organization the caller left is no longer valid; fall back to
      // the personal organization instead of pointing requests at a 404.
      const requested = get().requestedOrgId;
      if (requested && !data.orgs.some((org) => org.id === requested)) {
        writeStoredOrgId(null);
        set({ requestedOrgId: null });
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  loadCurrent: async () => {
    const requested = get().requestedOrgId;
    set({ loading: true, error: null });
    try {
      const context = await api.get<OrgCurrentContext>(
        `/api/orgs/current${orgScopedQuery(requested)}`,
      );
      set({ current: context, loading: false });
    } catch (err) {
      if (requested && isStatus(err, 404)) {
        // Membership was revoked or the organization was deleted. The server
        // never falls back silently, so the client resets to its personal org.
        writeStoredOrgId(null);
        set({ requestedOrgId: null });
        try {
          const personal =
            await api.get<OrgCurrentContext>('/api/orgs/current');
          set({ current: personal, loading: false });
          return;
        } catch (fallbackError) {
          set({
            current: null,
            loading: false,
            error:
              fallbackError instanceof Error
                ? fallbackError.message
                : String(fallbackError),
          });
          return;
        }
      }
      set({
        current: null,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  switchOrg: async (orgId) => {
    writeStoredOrgId(orgId);
    set({ requestedOrgId: orgId, current: null });
    await get().loadCurrent();
  },

  reset: () => {
    writeStoredOrgId(null);
    set({
      orgs: [],
      current: null,
      requestedOrgId: null,
      loading: false,
      error: null,
    });
  },

  hasPermission: (permission) =>
    get().current?.permissions.includes(permission) ?? false,
}));

/** `?orgId=` suffix for the currently selected organization. */
export function currentOrgQuery(): string {
  return orgScopedQuery(useOrgStore.getState().requestedOrgId);
}

/** Selected organization id, or null for the personal default. */
export function currentOrgId(): string | null {
  return useOrgStore.getState().requestedOrgId;
}
