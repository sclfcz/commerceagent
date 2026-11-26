import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Crown,
  Loader2,
  MailPlus,
  RefreshCw,
  ShieldCheck,
  UserMinus,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { EmojiAvatar } from '@/components/common/EmojiAvatar';
import { api } from '../../api/client';
import {
  useOrgStore,
  type OrgCurrentContext,
  type OrgMemberDetail,
  type OrgRolePublic,
} from '../../stores/org';
import { OrgInviteRedeem } from './OrgInviteRedeem';
import { formatOrgDate, orgErrorMessage } from './shared';

interface InviteResult {
  code: string;
  expires_at: string;
}

export function OrgMembersSection({ context }: { context: OrgCurrentContext }) {
  const orgId = context.org.id;
  const canManage = context.permissions.includes('org.members.manage');
  const [members, setMembers] = useState<OrgMemberDetail[]>([]);
  const [roles, setRoles] = useState<OrgRolePublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingUser, setPendingUser] = useState<string | null>(null);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteRoleId, setInviteRoleId] = useState('');
  const [inviteHours, setInviteHours] = useState('24');
  const [inviting, setInviting] = useState(false);
  const [inviteResult, setInviteResult] = useState<InviteResult | null>(null);

  const [removeTarget, setRemoveTarget] = useState<OrgMemberDetail | null>(
    null,
  );
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferTarget, setTransferTarget] = useState('');
  const [transferring, setTransferring] = useState(false);

  const grantableRoles = useMemo(
    () => roles.filter((role) => context.grantable_role_ids.includes(role.id)),
    [context.grantable_role_ids, roles],
  );
  const isOwner = context.role?.key === 'owner' && !context.org.is_personal;

  const load = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [memberData, roleData] = await Promise.all([
        api.get<{ members: OrgMemberDetail[] }>(
          `/api/orgs/${encodeURIComponent(orgId)}/members`,
        ),
        api.get<{ roles: OrgRolePublic[] }>(
          `/api/orgs/${encodeURIComponent(orgId)}/roles`,
        ),
      ]);
      setMembers(memberData.members);
      setRoles(roleData.roles);
    } catch (err) {
      setError(orgErrorMessage(err, '加载成员失败'));
    } finally {
      setLoading(false);
    }
  }, [canManage, orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!inviteRoleId && grantableRoles.length > 0) {
      setInviteRoleId(grantableRoles[0].id);
    }
  }, [grantableRoles, inviteRoleId]);

  if (!canManage) {
    return (
      <section className="rounded-xl border border-border bg-card p-6">
        <p className="text-sm text-muted-foreground">
          当前岗位没有成员管理权限（`org.members.manage`），无法查看成员名册。
        </p>
      </section>
    );
  }

  const issueInvite = async () => {
    if (!inviteRoleId) return;
    setInviting(true);
    try {
      const result = await api.post<InviteResult>(
        `/api/orgs/${encodeURIComponent(orgId)}/invites`,
        {
          role_id: inviteRoleId,
          expires_in_hours: Number(inviteHours),
        },
      );
      setInviteResult(result);
      toast.success('邀请码已生成，只显示这一次');
    } catch (err) {
      toast.error(orgErrorMessage(err, '生成邀请码失败'));
    } finally {
      setInviting(false);
    }
  };

  const copyInvite = async () => {
    if (!inviteResult) return;
    try {
      await navigator.clipboard.writeText(inviteResult.code);
      toast.success('邀请码已复制');
    } catch {
      toast.error('复制失败，请手动选择邀请码');
    }
  };

  const changeRole = async (member: OrgMemberDetail, roleId: string) => {
    if (roleId === member.role_id) return;
    setPendingUser(member.user_id);
    try {
      await api.patch<{ member: OrgMemberDetail }>(
        `/api/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(member.user_id)}`,
        { role_id: roleId },
      );
      await load();
      if (member.user_id === context.member?.user_id) {
        await useOrgStore.getState().loadCurrent();
      }
      toast.success('成员岗位已更新');
    } catch (err) {
      toast.error(orgErrorMessage(err, '更新岗位失败'));
    } finally {
      setPendingUser(null);
    }
  };

  const removeMember = async () => {
    if (!removeTarget) return;
    setPendingUser(removeTarget.user_id);
    try {
      await api.delete(
        `/api/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(removeTarget.user_id)}`,
      );
      toast.success('已移除成员');
      setRemoveTarget(null);
      await load();
      if (removeTarget.user_id === context.member?.user_id) {
        await useOrgStore.getState().loadOrgs();
        await useOrgStore.getState().loadCurrent();
      }
    } catch (err) {
      toast.error(orgErrorMessage(err, '移除成员失败'));
    } finally {
      setPendingUser(null);
    }
  };

  const transferOwnership = async () => {
    if (!transferTarget) return;
    setTransferring(true);
    try {
      await api.post(
        `/api/orgs/${encodeURIComponent(orgId)}/transfer-ownership`,
        { user_id: transferTarget },
      );
      toast.success('已转让店长身份；你现在是该组织的管理员');
      setTransferOpen(false);
      setTransferTarget('');
      await useOrgStore.getState().loadOrgs();
      await useOrgStore.getState().loadCurrent();
      await load();
    } catch (err) {
      toast.error(orgErrorMessage(err, '转让店长失败'));
    } finally {
      setTransferring(false);
    }
  };

  const transferCandidates = members.filter(
    (member) =>
      member.user_id !== context.org.owner_user_id &&
      member.status === 'active' &&
      member.user_status === 'active',
  );

  return (
    <div className="space-y-5">
      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">成员</h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              邀请外部账号加入本组织，并按岗位授予最小权限。
              店长不能被移除或降级；只有你能授出的岗位才会出现在下拉框里。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => void load()}
              disabled={loading}
              aria-label="刷新成员"
            >
              <RefreshCw
                className={`size-4 ${loading ? 'animate-spin' : ''}`}
              />
            </Button>
            <Button
              type="button"
              className="ecom-cta"
              onClick={() => {
                setInviteResult(null);
                setInviteOpen(true);
              }}
              disabled={grantableRoles.length === 0}
            >
              <MailPlus className="size-4" />
              邀请成员
            </Button>
          </div>
        </div>

        <div className="px-5 py-4">
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在加载成员
            </div>
          ) : error ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive"
            >
              {error}
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {members.map((member) => {
                const isOrgOwner = member.user_id === context.org.owner_user_id;
                const currentRoleInList = grantableRoles.some(
                  (role) => role.id === member.role_id,
                );
                const busy = pendingUser === member.user_id;
                return (
                  <li
                    key={member.user_id}
                    className="flex flex-wrap items-center gap-3 py-3"
                  >
                    <EmojiAvatar
                      imageUrl={member.avatar_url}
                      emoji={member.avatar_emoji}
                      color={member.avatar_color}
                      fallbackChar={
                        (member.display_name || member.username || '?')[0]
                      }
                      size="md"
                      className="size-9"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {member.display_name || member.username}
                        </span>
                        {isOrgOwner && (
                          <Badge variant="warning">
                            <Crown className="size-3" />
                            店长
                          </Badge>
                        )}
                        {member.status !== 'active' && (
                          <Badge variant="secondary">已停用</Badge>
                        )}
                        {member.user_status !== 'active' && (
                          <Badge variant="error">账号不可用</Badge>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-muted-foreground">
                        @{member.username} · 加入于{' '}
                        {formatOrgDate(member.created_at)}
                      </div>
                    </div>
                    {isOrgOwner ? (
                      <Badge variant="outline">{member.role_name}</Badge>
                    ) : (
                      <>
                        <Select
                          value={member.role_id}
                          onValueChange={(value) =>
                            void changeRole(member, value)
                          }
                          disabled={busy || grantableRoles.length === 0}
                        >
                          <SelectTrigger
                            className="h-9 w-[150px]"
                            aria-label={`${member.display_name || member.username} 的岗位`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {!currentRoleInList && (
                              <SelectItem value={member.role_id} disabled>
                                {member.role_name}（不可分配）
                              </SelectItem>
                            )}
                            {grantableRoles.map((role) => (
                              <SelectItem key={role.id} value={role.id}>
                                {role.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-error hover:bg-error-bg hover:text-error"
                          onClick={() => setRemoveTarget(member)}
                          disabled={busy}
                        >
                          {busy ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <UserMinus className="size-3.5" />
                          )}
                          移除
                        </Button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-5">
          <OrgInviteRedeem />
        </section>
        {isOwner && (
          <section className="rounded-xl border border-border bg-card p-5">
            <div className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">
                  转让店长
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  转让后你将成为管理员。店长身份决定组织的最终控制权，
                  该操作不可由对方拒绝。
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              className="mt-3"
              onClick={() => setTransferOpen(true)}
              disabled={transferCandidates.length === 0}
            >
              <Users className="size-4" />
              选择接手成员
            </Button>
          </section>
        )}
      </div>

      <Dialog
        open={inviteOpen}
        onOpenChange={(open) => {
          if (inviting) return;
          setInviteOpen(open);
          if (!open) setInviteResult(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>邀请成员</DialogTitle>
          </DialogHeader>
          {inviteResult ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                邀请码只显示这一次，请在关闭前复制并通过安全渠道发送。
              </p>
              <div className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
                <code className="min-w-0 flex-1 break-all font-mono text-xs">
                  {inviteResult.code}
                </code>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void copyInvite()}
                >
                  <Copy className="size-3.5" />
                  复制
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                有效期至 {formatOrgDate(inviteResult.expires_at)}
                ，仅可使用一次。
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                  加入后的岗位
                </label>
                <Select value={inviteRoleId} onValueChange={setInviteRoleId}>
                  <SelectTrigger aria-label="邀请岗位">
                    <SelectValue placeholder="选择岗位" />
                  </SelectTrigger>
                  <SelectContent>
                    {grantableRoles.map((role) => (
                      <SelectItem key={role.id} value={role.id}>
                        {role.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {grantableRoles.length === 0 && (
                  <p className="mt-1 text-xs text-destructive">
                    你没有任何可授出的岗位，无法邀请成员。
                  </p>
                )}
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                  有效期
                </label>
                <Select value={inviteHours} onValueChange={setInviteHours}>
                  <SelectTrigger aria-label="邀请码有效期">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">1 小时</SelectItem>
                    <SelectItem value="24">24 小时</SelectItem>
                    <SelectItem value="72">3 天</SelectItem>
                    <SelectItem value="168">7 天</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <DialogFooter>
            {inviteResult ? (
              <Button type="button" onClick={() => setInviteOpen(false)}>
                我已保存
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setInviteOpen(false)}
                  disabled={inviting}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  className="ecom-cta"
                  onClick={() => void issueInvite()}
                  disabled={inviting || !inviteRoleId}
                >
                  {inviting ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <MailPlus className="size-4" />
                  )}
                  生成邀请码
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={transferOpen}
        onOpenChange={(open) => !transferring && setTransferOpen(open)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>转让店长</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm leading-6 text-muted-foreground">
              选择一位 active
              成员接手店长。你将成为管理员，之后由新店长决定你的岗位。
            </p>
            <Select value={transferTarget} onValueChange={setTransferTarget}>
              <SelectTrigger aria-label="接手成员">
                <SelectValue placeholder="选择成员" />
              </SelectTrigger>
              <SelectContent>
                {transferCandidates.map((member) => (
                  <SelectItem key={member.user_id} value={member.user_id}>
                    {member.display_name || member.username}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setTransferOpen(false)}
              disabled={transferring}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void transferOwnership()}
              disabled={transferring || !transferTarget}
            >
              {transferring && <Loader2 className="size-4 animate-spin" />}
              确认转让
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!removeTarget}
        onClose={() => setRemoveTarget(null)}
        onConfirm={() => void removeMember()}
        title="移除成员"
        message={`确认将「${
          removeTarget?.display_name || removeTarget?.username || ''
        }」移出组织？该成员的已建立 WebSocket 会立即断开，其成员会话运行身份失效。`}
        confirmText="移除"
        confirmVariant="danger"
        loading={pendingUser === removeTarget?.user_id}
      />
    </div>
  );
}
