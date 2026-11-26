import { useEffect, useMemo, useState } from 'react';
import { Bot, Check, Loader2, UserRound } from 'lucide-react';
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
import { EmojiAvatar } from '@/components/common/EmojiAvatar';
import { api } from '../../api/client';
import { useAgentProfilesStore } from '../../stores/agent-profiles';
import type { AgentInfo, AgentProfile } from '../../types';
import { cn } from '@/lib/utils';

/**
 * Session-level AgentProfile switch. A workspace keeps one profile for the main
 * session, while each runtime session may pick another profile of the same
 * organization; member-identity profiles are only valid on conversation
 * sessions because they resolve an actor per turn.
 */
export function SessionProfileDialog({
  open,
  onOpenChange,
  jid,
  agent,
  onSwitched,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jid: string;
  agent: AgentInfo | null;
  onSwitched?: () => void;
}) {
  const profiles = useAgentProfilesStore((state) => state.profiles);
  const loading = useAgentProfilesStore((state) => state.loading);
  const loadProfiles = useAgentProfilesStore((state) => state.loadProfiles);
  const [selected, setSelected] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelected(agent?.agent_profile_id ?? '');
    setError(null);
    void loadProfiles();
  }, [open, agent?.agent_profile_id, loadProfiles]);

  const isConversation = agent?.kind === 'conversation';
  const candidates = useMemo(
    () =>
      profiles.filter(
        (profile) =>
          profile.status === 'active' &&
          (profile.run_as !== 'member' || isConversation),
      ),
    [isConversation, profiles],
  );
  const groups = useMemo(
    () => [
      {
        key: 'service' as const,
        label: '服务身份',
        hint: '身份固定，不随发送者变化',
        items: candidates.filter(
          (profile) => (profile.run_as ?? 'service') === 'service',
        ),
      },
      {
        key: 'member' as const,
        label: '成员身份',
        hint: '每轮按会话创建人或 IM 发送者的岗位解析能力',
        items: candidates.filter((profile) => profile.run_as === 'member'),
      },
    ],
    [candidates],
  );

  const save = async () => {
    if (!agent) return;
    setSaving(true);
    setError(null);
    try {
      await api.put(
        `/api/groups/${encodeURIComponent(jid)}/agents/${encodeURIComponent(agent.id)}/agent-profile`,
        { agent_profile_id: selected || null },
      );
      toast.success(selected ? '会话智能体已切换' : '已恢复工作区默认智能体');
      onOpenChange(false);
      onSwitched?.();
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : '切换会话智能体失败';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>切换会话 Profile</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-xs leading-5 text-muted-foreground">
            只影响这个会话，不改工作区默认智能体。成员身份只能用于对话会话；
            切换后当前暖运行时会按新身份重建。
          </p>
          {loading && profiles.length === 0 ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在加载 Profile
            </div>
          ) : candidates.length === 0 ? (
            <p className="rounded-md border border-dashed px-3 py-3 text-xs text-muted-foreground">
              当前组织还没有可用的 Profile。
            </p>
          ) : (
            <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
              <ProfileOption
                active={selected === ''}
                title="跟随工作区默认"
                subtitle="清除会话级覆盖"
                icon={<Bot className="size-4" />}
                onSelect={() => setSelected('')}
              />
              {groups.map((group) =>
                group.items.length === 0 ? null : (
                  <div key={group.key} className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                      {group.key === 'member' ? (
                        <UserRound className="size-3" />
                      ) : (
                        <Bot className="size-3" />
                      )}
                      {group.label}
                      <span className="font-normal">· {group.hint}</span>
                    </div>
                    {group.items.map((profile) => (
                      <ProfileOption
                        key={profile.id}
                        active={selected === profile.id}
                        title={profile.name}
                        subtitle={`${group.label} · v${profile.version}${
                          profile.is_default ? ' · 系统默认' : ''
                        }`}
                        avatar={profile}
                        onSelect={() => setSelected(profile.id)}
                      />
                    ))}
                  </div>
                ),
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            取消
          </Button>
          <Button
            type="button"
            onClick={() => void save()}
            disabled={saving || !agent}
          >
            {saving && <Loader2 className="size-4 animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProfileOption({
  active,
  title,
  subtitle,
  icon,
  avatar,
  onSelect,
}: {
  active: boolean;
  title: string;
  subtitle: string;
  icon?: React.ReactNode;
  avatar?: AgentProfile;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer',
        active
          ? 'border-primary/40 bg-primary/5'
          : 'border-border hover:bg-muted/50',
      )}
    >
      {avatar ? (
        <EmojiAvatar
          imageUrl={avatar.avatar_url}
          emoji={avatar.avatar_emoji}
          color={avatar.avatar_color}
          fallbackChar={avatar.name[0] ?? '?'}
          size="sm"
          className="size-8"
        />
      ) : (
        <span className="grid size-8 place-items-center rounded-full bg-muted text-muted-foreground">
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">
          {title}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {subtitle}
        </span>
      </span>
      {active ? (
        <Badge variant="secondary">
          <Check className="size-3" />
          当前
        </Badge>
      ) : null}
    </button>
  );
}
