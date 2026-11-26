import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { api } from '../../api/client';
import type {
  OrgCapability,
  OrgCapabilityRisk,
  OrgCurrentContext,
} from '../../stores/org';
import {
  orgCapabilityKindLabel,
  orgCapabilityRefError,
  parseOrgCapabilityRef,
} from '../../utils/org-capabilities';
import {
  RISK_LABELS,
  orgErrorMessage,
  riskBadgeClass,
  riskRank,
} from './shared';

interface MutationResult {
  capability?: OrgCapability;
  invalidated_runtime_jids?: number;
}

function groupKey(capability: OrgCapability): string {
  if (capability.kind === 'mcp_tool') return 'mcp_tool';
  if (capability.kind === 'mcp_server') return 'mcp_server';
  return 'skill';
}

const GROUP_LABELS: Record<string, string> = {
  skill: 'Skills',
  mcp_server: 'MCP Server',
  mcp_tool: 'MCP 工具',
};

export function OrgCapabilitiesSection({
  context,
}: {
  context: OrgCurrentContext;
}) {
  const orgId = context.org.id;
  const canManage = context.permissions.includes('org.manage');
  const [capabilities, setCapabilities] = useState<OrgCapability[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const [risk, setRisk] = useState<OrgCapabilityRisk>('read');
  const [submitting, setSubmitting] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<OrgCapability | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await api.get<{ capabilities: OrgCapability[] }>(
        `/api/orgs/${encodeURIComponent(orgId)}/capabilities`,
      );
      setCapabilities(data.capabilities);
    } catch (err) {
      setError(orgErrorMessage(err, '加载能力失败'));
    } finally {
      setLoading(false);
    }
  }, [canManage, orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  const parsed = parseOrgCapabilityRef(ref);
  const refError = ref.trim() ? orgCapabilityRefError(ref) : null;
  const grouped = useMemo(() => {
    const groups = new Map<string, OrgCapability[]>();
    for (const capability of capabilities) {
      const key = groupKey(capability);
      const bucket = groups.get(key) ?? [];
      bucket.push(capability);
      groups.set(key, bucket);
    }
    for (const bucket of groups.values()) {
      bucket.sort(
        (a, b) =>
          riskRank(a.risk) - riskRank(b.risk) || a.ref.localeCompare(b.ref),
      );
    }
    return [...groups.entries()];
  }, [capabilities]);
  const moneyCount = capabilities.filter(
    (capability) => capability.risk === 'money',
  ).length;
  const activeCount = capabilities.filter(
    (capability) => capability.status === 'active',
  ).length;

  const register = async () => {
    if (!parsed || refError || submitting) return;
    if (parsed.kind === 'host_skill' && !context.org.is_personal) {
      toast.error('团队组织不能登记宿主机 Skill');
      return;
    }
    setSubmitting(true);
    try {
      const result = await api.post<MutationResult>(
        `/api/orgs/${encodeURIComponent(orgId)}/capabilities`,
        {
          kind: parsed.kind === 'host_skill' ? 'skill' : parsed.kind,
          ref: parsed.ref,
          risk,
        },
      );
      if (result.capability) {
        setCapabilities((current) => [...current, result.capability!]);
      }
      setRef('');
      setRisk('read');
      toast.success('能力已登记');
      if ((result.invalidated_runtime_jids ?? 0) > 0) {
        toast.info(
          `已停止 ${result.invalidated_runtime_jids} 个受影响的暖 Runner`,
        );
      }
    } catch (err) {
      const message = orgErrorMessage(err, '登记能力失败');
      toast.error(
        message.includes('Unknown capability')
          ? '该能力在宿主机上不存在；请先在“运营能力”中创建对应 Skill 或 MCP'
          : message,
      );
    } finally {
      setSubmitting(false);
    }
  };

  const updateCapability = async (
    capability: OrgCapability,
    patch: { status?: 'active' | 'disabled' },
  ) => {
    setPendingId(capability.id);
    try {
      const result = await api.patch<MutationResult>(
        `/api/orgs/${encodeURIComponent(orgId)}/capabilities/${encodeURIComponent(capability.id)}`,
        patch,
      );
      if (result.capability) {
        setCapabilities((current) =>
          current.map((candidate) =>
            candidate.id === capability.id ? result.capability! : candidate,
          ),
        );
      }
      toast.success(patch.status === 'disabled' ? '能力已停用' : '能力已启用');
      if ((result.invalidated_runtime_jids ?? 0) > 0) {
        toast.info(
          `已停止 ${result.invalidated_runtime_jids} 个受影响的暖 Runner`,
        );
      }
    } catch (err) {
      toast.error(orgErrorMessage(err, '更新能力失败'));
    } finally {
      setPendingId(null);
    }
  };

  const removeCapability = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(
        `/api/orgs/${encodeURIComponent(orgId)}/capabilities/${encodeURIComponent(deleteTarget.id)}`,
      );
      setCapabilities((current) =>
        current.filter((candidate) => candidate.id !== deleteTarget.id),
      );
      toast.success('能力已删除');
      setDeleteTarget(null);
    } catch (err) {
      toast.error(orgErrorMessage(err, '删除能力失败'));
    } finally {
      setDeleting(false);
    }
  };

  if (!canManage) {
    return (
      <section className="rounded-xl border border-border bg-card p-6">
        <p className="text-sm text-muted-foreground">
          当前岗位没有组织设置权限（`org.manage`），无法登记或查看组织能力。
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      <section className="overflow-hidden rounded-xl border border-border bg-card ecom-card-lift">
        <div className="border-b border-border px-5 py-4">
          <h2 className="text-sm font-semibold text-foreground">登记能力</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            登记组织允许使用的 Skill 与 MCP 引用，并标注风险等级。 引用格式：
            <code>skill:&lt;id&gt;</code>、
            <code>mcp:&lt;system|user&gt;:&lt;id&gt;</code>、
            <code>mcp:&lt;system|user&gt;:&lt;id&gt;#&lt;tool&gt;</code>。
          </p>
        </div>
        <div className="space-y-4 px-5 py-5">
          <div className="grid gap-3 sm:grid-cols-[1fr_150px_auto] sm:items-end">
            <div>
              <label
                htmlFor="org-capability-ref"
                className="mb-1.5 block text-xs font-medium text-muted-foreground"
              >
                能力引用
              </label>
              <Input
                id="org-capability-ref"
                value={ref}
                onChange={(event) => setRef(event.target.value)}
                placeholder="mcp:user:orders 或 mcp:user:orders#refund"
                className="font-mono text-xs"
                aria-invalid={!!refError}
                aria-describedby={
                  refError ? 'org-capability-ref-error' : undefined
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void register();
                }}
              />
              <div className="mt-1 min-h-4 text-[11px]">
                {refError ? (
                  <span
                    id="org-capability-ref-error"
                    role="alert"
                    className="text-destructive"
                  >
                    {refError}
                  </span>
                ) : parsed ? (
                  <span className="text-muted-foreground">
                    识别为 {orgCapabilityKindLabel(parsed.kind)}
                    {parsed.toolName ? ` · 工具 ${parsed.toolName}` : ''}
                  </span>
                ) : null}
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                风险等级
              </label>
              <Select
                value={risk}
                onValueChange={(value) => setRisk(value as OrgCapabilityRisk)}
              >
                <SelectTrigger aria-label="能力风险等级">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="read">只读</SelectItem>
                  <SelectItem value="write">写操作</SelectItem>
                  <SelectItem value="money">资金（高风险）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              className="ecom-cta h-10"
              onClick={() => void register()}
              disabled={!parsed || !!refError || submitting}
            >
              {submitting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Plus className="size-4" />
              )}
              登记
            </Button>
          </div>
          {risk === 'money' && (
            <p className="flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <AlertTriangle className="size-4 shrink-0" />
              资金类能力会显著标红；请在岗位授权时只授予真正需要的成员。
            </p>
          )}
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">
              已登记能力
            </h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              共 {capabilities.length} 项，{activeCount} 项启用
              {moneyCount > 0 && (
                <span className="ml-1 font-medium text-rose-600">
                  · {moneyCount} 项资金风险
                </span>
              )}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => void load()}
            disabled={loading}
            aria-label="刷新能力"
          >
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        <div className="space-y-3 border-b border-dashed border-border bg-muted/20 px-5 py-3 text-[11px] leading-5 text-muted-foreground">
          <p className="flex items-start gap-2">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            某类能力一旦登记了任意一项，该类中未登记的能力在运行时一律不可用。
          </p>
          <p className="flex items-start gap-2">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            工具级登记只拦截“已登记但未授予”的工具；未登记的工具继续跟随 Server
            级授权。
          </p>
        </div>

        <div className="px-5 py-4">
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在加载能力
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive"
            >
              {error}
            </div>
          ) : capabilities.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              还没有登记能力。未登记任何能力时，组织不限制该类能力。
            </p>
          ) : (
            <div className="space-y-5">
              {grouped.map(([key, entries]) => (
                <div key={key}>
                  <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    {GROUP_LABELS[key] ?? key}
                  </h3>
                  <ul className="mt-2 divide-y divide-border">
                    {entries.map((capability) => (
                      <li
                        key={capability.id}
                        className={`flex flex-wrap items-center gap-2 py-2.5 ${
                          capability.risk === 'money'
                            ? 'border-l-2 border-rose-500 pl-2.5'
                            : 'pl-3'
                        }`}
                      >
                        <code className="min-w-0 flex-1 break-all text-xs text-foreground">
                          {capability.ref}
                        </code>
                        <span
                          className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${riskBadgeClass(capability.risk)}`}
                        >
                          {RISK_LABELS[capability.risk]}
                        </span>
                        {capability.status === 'active' ? (
                          <Badge variant="success">启用</Badge>
                        ) : (
                          <Badge variant="secondary">已停用</Badge>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={pendingId === capability.id}
                          onClick={() =>
                            void updateCapability(capability, {
                              status:
                                capability.status === 'active'
                                  ? 'disabled'
                                  : 'active',
                            })
                          }
                        >
                          {pendingId === capability.id ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <ShieldOff className="size-3.5" />
                          )}
                          {capability.status === 'active' ? '停用' : '启用'}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-error hover:bg-error-bg hover:text-error"
                          onClick={() => setDeleteTarget(capability)}
                        >
                          <Trash2 className="size-3.5" />
                          删除
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void removeCapability()}
        title="删除能力"
        message={`确认删除「${deleteTarget?.ref ?? ''}」？删除后该引用不再是组织已登记能力；引用了它的岗位授予需要重新调整。`}
        confirmText="删除"
        confirmVariant="danger"
        loading={deleting}
      />
    </div>
  );
}
