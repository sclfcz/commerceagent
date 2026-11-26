import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, Check, Loader2, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useOrgStore } from '../../stores/org';
import { useChatStore } from '../../stores/chat';
import { useGroupsStore } from '../../stores/groups';
import { useAgentProfilesStore } from '../../stores/agent-profiles';

/**
 * Organization switcher for callers that belong to more than one organization.
 * Switching only changes the `?orgId=` sent by organization-scoped requests and
 * reloads the workspace list; every permission decision stays on the server.
 */
export function OrgSwitcher() {
  const navigate = useNavigate();
  const orgs = useOrgStore((state) => state.orgs);
  const current = useOrgStore((state) => state.current);
  const requestedOrgId = useOrgStore((state) => state.requestedOrgId);
  const switchOrg = useOrgStore((state) => state.switchOrg);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const activeId = current?.org.id ?? requestedOrgId;

  const handleSwitch = useCallback(
    async (orgId: string) => {
      if (orgId === activeId || pendingId) return;
      setPendingId(orgId);
      try {
        await switchOrg(orgId);
        await Promise.allSettled([
          useChatStore.getState().loadGroups({ force: true }),
          useGroupsStore.getState().loadGroups(),
          useAgentProfilesStore.getState().loadProfiles(),
        ]);
        const name =
          useOrgStore.getState().orgs.find((org) => org.id === orgId)?.name ??
          '组织';
        toast.success(`已切换到「${name}」`);
        setOpen(false);
        navigate('/chat');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '切换组织失败');
      } finally {
        setPendingId(null);
      }
    },
    [activeId, navigate, pendingId, switchOrg],
  );

  // A single-organization account has nothing to switch between.
  if (orgs.length <= 1 || !current) return null;

  const canManage = current.permissions.some(
    (permission) =>
      permission === 'org.members.manage' || permission === 'org.manage',
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`当前组织：${current.org.name}`}
              className="mb-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <span className="text-[13px] font-semibold leading-none">
                {current.org.is_personal
                  ? '个人'
                  : current.org.name.trim().slice(0, 2)}
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">
          组织：{current.org.name}
          {current.role ? ` · ${current.role.name}` : ''}
        </TooltipContent>
      </Tooltip>
      <PopoverContent side="right" align="start" className="w-64 p-1">
        <div className="border-b border-border px-3 py-2">
          <div className="text-xs font-medium text-foreground">当前组织</div>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {current.org.name}
            {current.role ? ` · ${current.role.name}` : ''}
          </div>
        </div>
        <div className="max-h-64 overflow-y-auto py-1">
          {orgs.map((org) => {
            const isActive = org.id === current.org.id;
            return (
              <button
                key={org.id}
                type="button"
                onClick={() => void handleSwitch(org.id)}
                disabled={pendingId !== null}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm transition-colors cursor-pointer',
                  isActive
                    ? 'bg-primary/10 text-primary'
                    : 'text-foreground hover:bg-accent',
                )}
              >
                <Building2 className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{org.name}</span>
                {org.is_personal && (
                  <span className="text-[10px] text-muted-foreground">
                    个人
                  </span>
                )}
                {pendingId === org.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  isActive && <Check className="h-3.5 w-3.5" />
                )}
              </button>
            );
          })}
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              navigate('/org');
            }}
            className="mt-1 flex w-full items-center gap-2 rounded-md border-t border-border px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
          >
            <Settings2 className="h-3.5 w-3.5" />
            组织管理
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
