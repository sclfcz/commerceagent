import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Building2,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Users,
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
import { api } from '../api/client';
import {
  useOrgStore,
  type OrganizationPublic,
  type OrgCurrentContext,
} from '../stores/org';
import { useChatStore } from '../stores/chat';
import { useGroupsStore } from '../stores/groups';
import { OrgMembersSection } from './org/OrgMembersSection';
import { OrgRolesSection } from './org/OrgRolesSection';
import { OrgCapabilitiesSection } from './org/OrgCapabilitiesSection';
import { OrgInviteRedeem } from './org/OrgInviteRedeem';
import { orgErrorMessage } from './org/shared';

type OrgSectionKey = 'members' | 'roles' | 'capabilities';

interface SectionTab {
  key: OrgSectionKey;
  label: string;
}

function sectionTabs(context: OrgCurrentContext): SectionTab[] {
  const tabs: SectionTab[] = [];
  if (
    !context.org.is_personal &&
    context.permissions.includes('org.members.manage')
  ) {
    tabs.push({ key: 'members', label: '成员' });
    tabs.push({ key: 'roles', label: '岗位' });
  }
  if (context.permissions.includes('org.manage')) {
    tabs.push({ key: 'capabilities', label: '能力' });
  }
  return tabs;
}

export function OrgPage() {
  const params = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const current = useOrgStore((state) => state.current);
  const orgs = useOrgStore((state) => state.orgs);
  const loading = useOrgStore((state) => state.loading);
  const error = useOrgStore((state) => state.error);
  const loadCurrent = useOrgStore((state) => state.loadCurrent);
  const switchOrg = useOrgStore((state) => state.switchOrg);
  const [switching, setSwitching] = useState(false);
  const [teamName, setTeamName] = useState('');
  const [creatingTeam, setCreatingTeam] = useState(false);

  const tabs = useMemo(() => (current ? sectionTabs(current) : []), [current]);
  const activeTab: OrgSectionKey | null =
    tabs.find((tab) => tab.key === params.section)?.key ?? tabs[0]?.key ?? null;

  useEffect(() => {
    if (!current) void loadCurrent();
  }, [current, loadCurrent]);

  const handleSwitch = useCallback(
    async (orgId: string) => {
      if (!current || orgId === current.org.id || switching) return;
      setSwitching(true);
      try {
        await switchOrg(orgId);
        await Promise.allSettled([
          useChatStore.getState().loadGroups({ force: true }),
          useGroupsStore.getState().loadGroups(),
        ]);
        navigate('/org');
      } catch (err) {
        toast.error(orgErrorMessage(err, '切换组织失败'));
      } finally {
        setSwitching(false);
      }
    },
    [current, navigate, switchOrg, switching],
  );

  const createTeam = async () => {
    const name = teamName.trim();
    if (!name || creatingTeam) return;
    setCreatingTeam(true);
    try {
      const created = await api.post<{ org: OrganizationPublic }>('/api/orgs', {
        name,
      });
      setTeamName('');
      await useOrgStore.getState().loadOrgs();
      await switchOrg(created.org.id);
      toast.success('团队组织已创建');
      navigate('/org/members');
    } catch (err) {
      toast.error(orgErrorMessage(err, '创建团队组织失败'));
    } finally {
      setCreatingTeam(false);
    }
  };

  if (!current) {
    return (
      <div className="min-h-full bg-background px-4 py-8 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-5xl">
          {loading ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 rounded-xl border border-border bg-card/40 p-6 text-sm text-muted-foreground"
            >
              <Loader2 className="size-4 animate-spin" />
              正在加载组织…
            </div>
          ) : (
            <div
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive"
            >
              {error ?? '无法加载组织信息'}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="ml-3"
                onClick={() => void loadCurrent()}
              >
                <RefreshCw className="size-3.5" />
                重试
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const org = current.org;
  const isPersonal = org.is_personal;

  return (
    <div className="min-h-full bg-background px-4 py-5 sm:px-6 lg:px-8 lg:py-8">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="ecom-hero-glow overflow-hidden rounded-2xl border border-border bg-card px-5 py-5 sm:px-6 sm:py-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Building2 className="size-5" />
                </span>
                <h1 className="text-lg font-semibold tracking-tight text-foreground">
                  {isPersonal ? '个人组织' : org.name}
                </h1>
                {current.role && (
                  <Badge variant={isPersonal ? 'secondary' : 'info'}>
                    {current.role.name}
                  </Badge>
                )}
                {isPersonal && (
                  <Badge variant="outline">
                    <Lock className="size-3" />
                    固定本人
                  </Badge>
                )}
              </div>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                {isPersonal
                  ? '个人组织只包含你自己，工作区与智能体默认归属这里。创建团队组织后可以邀请成员，并按岗位授权。'
                  : '成员、岗位与组织能力共同决定谁能使用哪些工作区、智能体和业务能力。所有限制都由后端执行。'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {orgs.length > 1 && (
                <Select
                  value={org.id}
                  onValueChange={(value) => void handleSwitch(value)}
                  disabled={switching}
                >
                  <SelectTrigger
                    className="h-9 w-[190px]"
                    aria-label="切换当前组织"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {orgs.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidate.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {switching && (
                <Loader2 className="size-4 animate-spin text-muted-foreground" />
              )}
            </div>
          </div>

          <div className="ecom-trust-row text-[11px]">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="size-3.5" />
              后端 ACL 判定
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Users className="size-3.5" />
              岗位最小权限
            </span>
            <span>敏感变更会失效受影响的暖 Runner</span>
          </div>
        </header>

        {tabs.length > 0 && (
          <nav
            aria-label="组织管理分区"
            className="flex flex-wrap gap-1 rounded-xl border border-border bg-muted/30 p-1"
          >
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => navigate(`/org/${tab.key}`)}
                aria-current={activeTab === tab.key ? 'page' : undefined}
                className={`rounded-lg px-3.5 py-2 text-sm transition-colors cursor-pointer ${
                  activeTab === tab.key
                    ? 'bg-background font-medium text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        )}

        {isPersonal ? (
          <PersonalOrgPanel
            teamName={teamName}
            onTeamNameChange={setTeamName}
            onCreateTeam={() => void createTeam()}
            creatingTeam={creatingTeam}
          />
        ) : null}

        {activeTab === 'members' && !isPersonal && (
          <OrgMembersSection key={`members-${org.id}`} context={current} />
        )}
        {activeTab === 'roles' && !isPersonal && (
          <OrgRolesSection key={`roles-${org.id}`} context={current} />
        )}
        {activeTab === 'capabilities' && (
          <OrgCapabilitiesSection
            key={`capabilities-${org.id}`}
            context={current}
          />
        )}

        {!isPersonal && tabs.length === 0 && (
          <section className="rounded-xl border border-border bg-card p-6">
            <p className="text-sm text-muted-foreground">
              你当前是该组织的成员，但岗位没有成员、岗位或能力管理权限。
              如需调整请让店长或管理员修改你的岗位。
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

function PersonalOrgPanel({
  teamName,
  onTeamNameChange,
  onCreateTeam,
  creatingTeam,
}: {
  teamName: string;
  onTeamNameChange: (value: string) => void;
  onCreateTeam: () => void;
  creatingTeam: boolean;
}) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="overflow-hidden rounded-xl border border-border bg-card ecom-card-lift">
        <div className="border-b border-border px-5 py-4">
          <h2 className="text-sm font-semibold text-foreground">
            创建团队组织
          </h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            创建后你成为店长，可以邀请成员、复制岗位并登记组织能力。
          </p>
        </div>
        <div className="space-y-3 px-5 py-5">
          <div>
            <label
              htmlFor="org-team-name"
              className="mb-1.5 block text-xs font-medium text-muted-foreground"
            >
              组织名称
            </label>
            <Input
              id="org-team-name"
              value={teamName}
              onChange={(event) => onTeamNameChange(event.target.value)}
              placeholder="例如：跨境旗舰店"
              maxLength={100}
              onKeyDown={(event) => {
                if (event.key === 'Enter') onCreateTeam();
              }}
            />
          </div>
          <Button
            type="button"
            className="ecom-cta"
            onClick={onCreateTeam}
            disabled={creatingTeam || !teamName.trim()}
          >
            {creatingTeam ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Plus className="size-4" />
            )}
            创建团队组织
          </Button>
        </div>
      </section>
      <section className="rounded-xl border border-border bg-card p-5">
        <OrgInviteRedeem />
      </section>
    </div>
  );
}
