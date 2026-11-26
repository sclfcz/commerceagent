import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CopyPlus,
  Loader2,
  Lock,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { api } from '../../api/client';
import {
  useOrgStore,
  type OrgCapabilityOption,
  type OrgCurrentContext,
  type OrgRolePublic,
} from '../../stores/org';
import {
  capabilityGrantCovers,
  isGrantHeldBy,
  orgCapabilityKindLabel,
} from '../../utils/org-capabilities';
import {
  groupOrgPermissions,
  orgPermissionLabel,
} from '../../utils/org-permissions';
import { RISK_LABELS, orgErrorMessage, riskBadgeClass } from './shared';

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = sorted(left);
  const b = sorted(right);
  return a.every((value, index) => value === b[index]);
}

export function OrgRolesSection({ context }: { context: OrgCurrentContext }) {
  const orgId = context.org.id;
  const canRead = context.permissions.includes('org.members.manage');
  const canWrite = context.permissions.includes('org.manage');
  const actorPermissions = context.role?.permissions ?? [];
  const actorGrants = context.role?.capability_grants ?? [];
  const wildcards = useMemo(
    () =>
      context.org.is_personal
        ? ['skill:*', 'host_skill:*', 'mcp:*']
        : ['skill:*', 'mcp:*'],
    [context.org.is_personal],
  );

  const [roles, setRoles] = useState<OrgRolePublic[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [grants, setGrants] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyName, setCopyName] = useState('');
  const [copyKey, setCopyKey] = useState('');
  const [copying, setCopying] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OrgRolePublic | null>(null);
  const [deleting, setDeleting] = useState(false);

  const selected = roles.find((role) => role.id === selectedId) ?? null;

  const load = useCallback(async () => {
    if (!canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await api.get<{ roles: OrgRolePublic[] }>(
        `/api/orgs/${encodeURIComponent(orgId)}/roles`,
      );
      setRoles(data.roles);
      setSelectedId((current) => {
        if (current && data.roles.some((role) => role.id === current))
          return current;
        return data.roles[0]?.id ?? null;
      });
    } catch (err) {
      setError(orgErrorMessage(err, '加载岗位失败'));
    } finally {
      setLoading(false);
    }
  }, [canRead, orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selected) return;
    setPermissions(selected.permissions);
    setGrants(selected.capability_grants);
  }, [selected?.id, selected?.version]);

  const permissionsDirty =
    !!selected && !sameSet(permissions, selected.permissions);
  const grantsDirty =
    !!selected && !sameSet(grants, selected.capability_grants);
  const dirty = permissionsDirty || grantsDirty;

  const togglePermission = (permission: string, checked: boolean) => {
    setPermissions((current) =>
      checked
        ? sorted([...current, permission])
        : current.filter((value) => value !== permission),
    );
  };

  const toggleGrant = (ref: string, checked: boolean) => {
    setGrants((current) =>
      checked
        ? sorted([...current, ref])
        : current.filter((value) => value !== ref),
    );
  };

  const save = async () => {
    if (!selected || !dirty || saving) return;
    setSaving(true);
    try {
      let next = selected;
      if (permissionsDirty && !selected.is_builtin) {
        const response = await api.patch<{ role: OrgRolePublic }>(
          `/api/orgs/${encodeURIComponent(orgId)}/roles/${encodeURIComponent(selected.id)}`,
          { permissions },
        );
        next = response.role;
      }
      if (grantsDirty) {
        const response = await api.put<{ role: OrgRolePublic }>(
          `/api/orgs/${encodeURIComponent(orgId)}/roles/${encodeURIComponent(selected.id)}/capability-grants`,
          { grants },
        );
        next = response.role;
      }
      setRoles((current) =>
        current.map((role) => (role.id === next.id ? next : role)),
      );
      // Echo the server's canonical value instead of the local draft.
      setPermissions(next.permissions);
      setGrants(next.capability_grants);
      if (context.member?.role_id === next.id) {
        await useOrgStore.getState().loadCurrent();
      }
      toast.success('岗位已保存');
    } catch (err) {
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: unknown }).status)
          : 0;
      if (status === 404) {
        toast.error('岗位已被删除或超出你的可管理范围');
        await load();
      } else {
        toast.error(orgErrorMessage(err, '保存岗位失败'));
      }
    } finally {
      setSaving(false);
    }
  };

  const openCopy = () => {
    if (!selected) return;
    setCopyName(`${selected.name} 副本`);
    setCopyKey(`copy-${selected.key}`.slice(0, 64));
    setCopyOpen(true);
  };

  const createCopy = async () => {
    if (!selected || copying) return;
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(copyKey)) {
      toast.error('岗位标识需以小写字母开头，只能包含小写字母、数字、_ 和 -');
      return;
    }
    setCopying(true);
    try {
      const created = await api.post<{ role: OrgRolePublic }>(
        `/api/orgs/${encodeURIComponent(orgId)}/roles`,
        {
          key: copyKey,
          name: copyName.trim(),
          permissions: selected.permissions,
        },
      );
      let role = created.role;
      if (selected.capability_grants.length > 0) {
        const granted = await api.put<{ role: OrgRolePublic }>(
          `/api/orgs/${encodeURIComponent(orgId)}/roles/${encodeURIComponent(role.id)}/capability-grants`,
          { grants: selected.capability_grants },
        );
        role = granted.role;
      }
      setRoles((current) => [...current, role]);
      setSelectedId(role.id);
      setPermissions(role.permissions);
      setGrants(role.capability_grants);
      setCopyOpen(false);
      toast.success('已复制为自定义岗位');
    } catch (err) {
      toast.error(orgErrorMessage(err, '复制岗位失败'));
    } finally {
      setCopying(false);
    }
  };

  const removeRole = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(
        `/api/orgs/${encodeURIComponent(orgId)}/roles/${encodeURIComponent(deleteTarget.id)}`,
      );
      toast.success('岗位已删除');
      setDeleteTarget(null);
      setSelectedId(null);
      await load();
    } catch (err) {
      toast.error(orgErrorMessage(err, '删除岗位失败'));
    } finally {
      setDeleting(false);
    }
  };

  const capabilityGroups = useMemo(() => {
    const groups = new Map<string, OrgCapabilityOption[]>();
    for (const option of context.capability_options) {
      const label = orgCapabilityKindLabel(option.kind);
      const bucket = groups.get(label) ?? [];
      bucket.push(option);
      groups.set(label, bucket);
    }
    return [...groups.entries()];
  }, [context.capability_options]);

  if (!canRead) {
    return (
      <section className="rounded-xl border border-border bg-card p-6">
        <p className="text-sm text-muted-foreground">
          当前岗位没有成员与岗位管理权限（`org.members.manage`），无法查看岗位。
        </p>
      </section>
    );
  }

  const permissionGroups = groupOrgPermissions(context.available_permissions);

  return (
    <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
      <section className="h-fit overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold text-foreground">岗位</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => void load()}
            disabled={loading}
            aria-label="刷新岗位"
          >
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
        <ul className="max-h-[28rem] overflow-y-auto py-1">
          {roles.map((role) => (
            <li key={role.id}>
              <button
                type="button"
                onClick={() => setSelectedId(role.id)}
                className={`flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm transition-colors cursor-pointer ${
                  role.id === selectedId
                    ? 'bg-primary/10 text-primary'
                    : 'text-foreground hover:bg-muted/60'
                }`}
              >
                <ShieldAlert className="size-4 shrink-0 opacity-70" />
                <span className="min-w-0 flex-1 truncate">{role.name}</span>
                {role.is_builtin && (
                  <Badge variant="secondary" className="shrink-0">
                    内置
                  </Badge>
                )}
              </button>
            </li>
          ))}
          {!loading && roles.length === 0 && (
            <li className="px-4 py-6 text-center text-xs text-muted-foreground">
              暂无岗位
            </li>
          )}
        </ul>
      </section>

      <section className="overflow-hidden rounded-xl border border-border bg-card">
        {error ? (
          <div role="alert" className="px-5 py-4 text-sm text-destructive">
            {error}
          </div>
        ) : loading && !selected ? (
          <div className="flex items-center gap-2 px-5 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            正在加载岗位
          </div>
        ) : !selected ? (
          <div className="px-5 py-6 text-sm text-muted-foreground">
            选择左侧岗位进行配置。
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-foreground">
                    {selected.name}
                  </h2>
                  <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {selected.key}
                  </code>
                  {selected.is_builtin && (
                    <Badge variant="secondary">
                      <Lock className="size-3" />
                      内置岗位只读
                    </Badge>
                  )}
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {selected.is_builtin
                    ? '内置岗位的权限点固定，但能力授权可以调整；需要不同的权限组合时先复制为自定义岗位。'
                    : '岗位权限决定成员能做什么；能力授权再限制可用的 Skill 与 MCP。'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {selected.is_builtin ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={openCopy}
                    disabled={!canWrite}
                  >
                    <CopyPlus className="size-4" />
                    复制为自定义
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-error hover:bg-error-bg hover:text-error"
                    onClick={() => setDeleteTarget(selected)}
                    disabled={!canWrite}
                  >
                    <Trash2 className="size-4" />
                    删除
                  </Button>
                )}
              </div>
            </div>

            <div className="space-y-6 px-5 py-5">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  权限点
                </h3>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  只能勾选你自己持有的权限；未持有的项由后端拒绝并显示为禁用。
                </p>
                <div className="mt-3 space-y-4">
                  {permissionGroups.map((group) => (
                    <div key={group.group}>
                      <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        {group.group}
                      </div>
                      <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
                        {group.permissions.map((permission) => {
                          const held = actorPermissions.includes(permission);
                          const disabled =
                            selected.is_builtin || !canWrite || !held;
                          return (
                            <label
                              key={permission}
                              className={`flex items-start gap-2 rounded-md px-2 py-1.5 text-sm ${
                                disabled
                                  ? 'opacity-60'
                                  : 'cursor-pointer hover:bg-muted/50'
                              }`}
                              title={
                                !held
                                  ? '你的岗位未持有该权限，不能授予其他岗位'
                                  : undefined
                              }
                            >
                              <Checkbox
                                checked={permissions.includes(permission)}
                                disabled={disabled}
                                onCheckedChange={(checked) =>
                                  togglePermission(permission, checked === true)
                                }
                                aria-label={orgPermissionLabel(permission)}
                                className="mt-0.5"
                              />
                              <span className="min-w-0">
                                <span className="block text-foreground">
                                  {orgPermissionLabel(permission)}
                                </span>
                                <code className="text-[10px] text-muted-foreground">
                                  {permission}
                                </code>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="border-t border-border pt-5">
                <h3 className="text-sm font-semibold text-foreground">
                  能力授权
                </h3>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  授权取自组织已登记且启用的能力。通配符授予覆盖同类全部能力；
                  你只能授出自己持有的能力。
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {wildcards.map((wildcard) => {
                    const held = isGrantHeldBy(actorGrants, wildcard);
                    return (
                      <label
                        key={wildcard}
                        className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                          !canWrite || !held
                            ? 'opacity-60'
                            : 'cursor-pointer hover:bg-muted/50'
                        }`}
                        title={
                          !held ? '你的岗位未持有该能力' : '覆盖同类全部能力'
                        }
                      >
                        <Checkbox
                          checked={grants.includes(wildcard)}
                          disabled={!canWrite || !held}
                          onCheckedChange={(checked) =>
                            toggleGrant(wildcard, checked === true)
                          }
                          aria-label={wildcard}
                        />
                        <code>{wildcard}</code>
                      </label>
                    );
                  })}
                </div>
                {context.capability_options.length === 0 ? (
                  <p className="mt-3 rounded-md border border-dashed px-3 py-3 text-xs text-muted-foreground">
                    组织尚未登记任何能力。请在“能力”分区登记后回到这里授权。
                  </p>
                ) : (
                  <div className="mt-3 space-y-4">
                    {capabilityGroups.map(([label, options]) => (
                      <div key={label}>
                        <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {label}
                        </div>
                        <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
                          {options.map((option) => {
                            const coveredByWildcard = grants.some(
                              (grant) =>
                                grant.includes('*') &&
                                capabilityGrantCovers(grant, option.ref),
                            );
                            const held = isGrantHeldBy(actorGrants, option.ref);
                            const disabled =
                              !canWrite || !held || coveredByWildcard;
                            return (
                              <label
                                key={option.ref}
                                className={`flex items-start gap-2 rounded-md px-2 py-1.5 ${
                                  disabled
                                    ? 'opacity-60'
                                    : 'cursor-pointer hover:bg-muted/50'
                                }`}
                                title={
                                  coveredByWildcard
                                    ? '已被通配符授予覆盖'
                                    : !held
                                      ? '你的岗位未持有该能力'
                                      : undefined
                                }
                              >
                                <Checkbox
                                  checked={
                                    coveredByWildcard ||
                                    grants.includes(option.ref)
                                  }
                                  disabled={disabled}
                                  onCheckedChange={(checked) =>
                                    toggleGrant(option.ref, checked === true)
                                  }
                                  aria-label={option.ref}
                                  className="mt-0.5"
                                />
                                <span className="min-w-0">
                                  <code className="block break-all text-[11px] text-foreground">
                                    {option.ref}
                                  </code>
                                  <span
                                    className={`mt-1 inline-flex items-center rounded border px-1.5 py-0 text-[10px] ${riskBadgeClass(option.risk)}`}
                                  >
                                    {RISK_LABELS[option.risk]}
                                  </span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3">
              <div className="mr-auto text-xs text-muted-foreground">
                {!canWrite
                  ? '你的岗位没有 org.manage，无法修改岗位配置'
                  : selected.is_builtin && !grantsDirty
                    ? '内置岗位权限只读；能力授权可调整'
                    : dirty
                      ? '有未保存的修改'
                      : '所有更改已保存'}
              </div>
              <Button
                type="button"
                onClick={() => void save()}
                disabled={!canWrite || !dirty || saving}
              >
                {saving ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Save className="size-4" />
                )}
                保存岗位
              </Button>
            </div>
          </>
        )}
      </section>

      <Dialog
        open={copyOpen}
        onOpenChange={(open) => !copying && setCopyOpen(open)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>复制为自定义岗位</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                岗位名称
              </label>
              <Input
                value={copyName}
                onChange={(event) => setCopyName(event.target.value)}
                aria-label="岗位名称"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                岗位标识
              </label>
              <Input
                value={copyKey}
                onChange={(event) => setCopyKey(event.target.value)}
                aria-label="岗位标识"
                className="font-mono text-xs"
              />
              <p className="mt-1 text-[11px] text-muted-foreground">
                小写字母开头，只能包含小写字母、数字、_ 和 -。
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCopyOpen(false)}
              disabled={copying}
            >
              取消
            </Button>
            <Button
              type="button"
              onClick={() => void createCopy()}
              disabled={copying || !copyName.trim() || !copyKey.trim()}
            >
              {copying ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <CopyPlus className="size-4" />
              )}
              创建副本
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void removeRole()}
        title="删除岗位"
        message={`确认删除岗位「${deleteTarget?.name ?? ''}」？仍有成员使用该岗位时会被拒绝。`}
        confirmText="删除"
        confirmVariant="danger"
        loading={deleting}
      />
    </div>
  );
}
