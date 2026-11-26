import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, Ticket } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '../../api/client';
import { useOrgStore, type OrgMemberRow } from '../../stores/org';
import { useChatStore } from '../../stores/chat';
import { useGroupsStore } from '../../stores/groups';
import { orgErrorMessage } from './shared';

/** Redeem a one-time organization invite code and switch to that organization. */
export function OrgInviteRedeem({ className }: { className?: string }) {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const redeem = async () => {
    const trimmed = code.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const { member } = await api.post<{ member: OrgMemberRow }>(
        '/api/orgs/invites/redeem',
        { code: trimmed },
      );
      await useOrgStore.getState().loadOrgs();
      await useOrgStore.getState().switchOrg(member.org_id);
      await Promise.allSettled([
        useChatStore.getState().loadGroups({ force: true }),
        useGroupsStore.getState().loadGroups(),
      ]);
      setCode('');
      toast.success('已加入组织');
      navigate('/org/members');
    } catch (err) {
      const notFound =
        typeof err === 'object' &&
        err !== null &&
        'status' in err &&
        Number((err as { status?: unknown }).status) === 404;
      toast.error(
        notFound
          ? '邀请码无效、已使用或已过期'
          : orgErrorMessage(err, '兑换邀请码失败'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={className}>
      <div className="flex items-start gap-2">
        <Ticket className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">兑换邀请码</div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            收到组织邀请后在这里输入一次性邀请码；兑换成功会切换为该组织。
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Input
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="org-..."
          aria-label="组织邀请码"
          className="h-10 font-mono text-xs"
          onKeyDown={(event) => {
            if (event.key === 'Enter') void redeem();
          }}
        />
        <Button
          type="button"
          variant="outline"
          onClick={() => void redeem()}
          disabled={busy || !code.trim()}
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Ticket className="size-4" />
          )}
          兑换
        </Button>
      </div>
    </div>
  );
}
