import {
  MessageCircle,
  Clock4,
  Bot,
  Puzzle,
  BarChart3,
  Brain,
  Wallet,
  Settings,
  Building2,
} from 'lucide-react';

interface NavItem {
  path: string;
  icon: typeof MessageCircle;
  label: string;
  requiresBilling?: boolean;
  hideOnMobile?: boolean;
  /**
   * Shown only when the caller's role in the *current* organization holds one
   * of these permissions. Display-only: every route re-checks the ACL.
   */
  requiresAnyOrgPermission?: string[];
}

export const baseNavItems: NavItem[] = [
  { path: '/chat', icon: MessageCircle, label: '运营工作台' },
  {
    path: '/org',
    icon: Building2,
    label: '组织管理',
    requiresAnyOrgPermission: ['org.members.manage', 'org.manage'],
  },
  {
    path: '/agent-profiles',
    icon: Bot,
    label: '运营智能体',
    requiresAnyOrgPermission: ['agent.edit'],
  },
  { path: '/capabilities', icon: Puzzle, label: '运营能力' },
  { path: '/tasks', icon: Clock4, label: '任务中心' },
  { path: '/memory', icon: Brain, label: '记忆', hideOnMobile: true },
  {
    path: '/usage',
    icon: BarChart3,
    label: '数据分析',
    hideOnMobile: true,
    requiresAnyOrgPermission: ['usage.view'],
  },
  { path: '/billing', icon: Wallet, label: '费用中心', requiresBilling: true },
  { path: '/settings', icon: Settings, label: '系统设置' },
];

export function filterNavItems(
  billingEnabled: boolean,
  orgPermissions?: readonly string[],
) {
  return baseNavItems.filter((item) => {
    if (item.requiresBilling && !billingEnabled) return false;
    if (!item.requiresAnyOrgPermission) return true;
    return item.requiresAnyOrgPermission.some((permission) =>
      orgPermissions?.includes(permission),
    );
  });
}
