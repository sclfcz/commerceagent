import { Link } from 'react-router-dom';
import { Info, ShieldCheck, UserRound } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { AgentProfileRunAs } from '../../types';
import type { OrgCapabilityOption } from '../../stores/org';
import { orgCapabilityKindLabel } from '../../utils/org-capabilities';

const RISK_TEXT: Record<string, string> = {
  money: '资金',
  write: '写操作',
  read: '只读',
};

/**
 * `run_as` and `service_grants` editor. Both values are part of the runtime
 * identity hash: changing them is saved through the normal profile PATCH and
 * invalidates affected warm Runners on the server.
 */
export function AgentRunIdentityEditor({
  runAs,
  onRunAsChange,
  grants,
  onGrantsChange,
  options,
  isPersonalOrg,
  disabled = false,
}: {
  runAs: AgentProfileRunAs;
  onRunAsChange: (value: AgentProfileRunAs) => void;
  grants: string[];
  onGrantsChange: (next: string[]) => void;
  options: OrgCapabilityOption[];
  isPersonalOrg: boolean;
  disabled?: boolean;
}) {
  const wildcards = isPersonalOrg
    ? ['skill:*', 'host_skill:*', 'mcp:*']
    : ['skill:*', 'mcp:*'];

  const toggle = (ref: string, checked: boolean) => {
    const next = checked
      ? [...new Set([...grants, ref])].sort()
      : grants.filter((value) => value !== ref);
    onGrantsChange(next);
  };

  return (
    <section className="min-w-0 space-y-3 border-t border-border pt-5">
      <div>
        <h3 className="text-sm font-semibold text-foreground">运行身份</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          服务身份使用这里配置的能力授予；成员身份改用每轮实际发送者的组织岗位，
          因此只能绑定到会话。
        </p>
      </div>
      <div className="max-w-xl">
        <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
          运行方式
        </label>
        <Select
          value={runAs}
          onValueChange={(value) => onRunAsChange(value as AgentProfileRunAs)}
          disabled={disabled}
        >
          <SelectTrigger aria-label="智能体运行方式">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="service">
              服务身份 · 使用本智能体的能力授予
            </SelectItem>
            <SelectItem value="member">
              成员身份 · 使用发送者当前岗位
            </SelectItem>
          </SelectContent>
        </Select>
        <div className="mt-2 space-y-1 text-[11px] leading-5 text-muted-foreground">
          {runAs === 'service' ? (
            <p className="flex items-start gap-1.5">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
              适合工作区主会话、群聊与定时任务：身份固定，不随发送者变化。
              只能绑定工作区、会话或定时任务；能力范围由下方授予决定。
            </p>
          ) : (
            <p className="flex items-start gap-1.5">
              <UserRound className="mt-0.5 size-3.5 shrink-0" />
              适合一对一服务：每轮按会话创建人或绑定的 IM
              发送者解析岗位权限；不能绑定工作区或定时任务。
            </p>
          )}
        </div>
      </div>

      {runAs === 'service' ? (
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              能力授予
            </span>
            <Badge variant="secondary">{grants.length} 项</Badge>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {wildcards.map((wildcard) => (
              <label
                key={wildcard}
                className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                  disabled ? 'opacity-60' : 'cursor-pointer hover:bg-muted/50'
                }`}
              >
                <Checkbox
                  checked={grants.includes(wildcard)}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    toggle(wildcard, checked === true)
                  }
                  aria-label={wildcard}
                />
                <code>{wildcard}</code>
              </label>
            ))}
          </div>
          {options.length === 0 ? (
            <p className="mt-2 flex items-start gap-1.5 rounded-md border border-dashed px-3 py-2 text-[11px] leading-5 text-muted-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              当前组织还没有登记能力，服务身份不会被额外限制。需要收窄能力时先在
              <Link
                to="/org/capabilities"
                className="mx-1 text-primary underline"
              >
                组织能力
              </Link>
              登记。
            </p>
          ) : (
            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {options.map((option) => (
                <label
                  key={option.ref}
                  className={`flex items-start gap-2 rounded-md px-2 py-1.5 ${
                    disabled ? 'opacity-60' : 'cursor-pointer hover:bg-muted/50'
                  }`}
                >
                  <Checkbox
                    checked={grants.includes(option.ref)}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      toggle(option.ref, checked === true)
                    }
                    aria-label={option.ref}
                    className="mt-0.5"
                  />
                  <span className="min-w-0">
                    <code className="block break-all text-[11px] text-foreground">
                      {option.ref}
                    </code>
                    <span className="text-[10px] text-muted-foreground">
                      {orgCapabilityKindLabel(option.kind)} ·{' '}
                      {RISK_TEXT[option.risk] ?? option.risk}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="rounded-md border border-dashed px-3 py-2 text-[11px] leading-5 text-muted-foreground">
          成员身份不使用服务授予；会话每轮按实际发送者的岗位计算能力，保存时会清空
          `service_grants`。
        </p>
      )}
    </section>
  );
}
