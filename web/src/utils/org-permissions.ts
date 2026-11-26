/** Display labels for `ORG_PERMISSIONS` (source: `src/org-store.ts`). */
const ORG_PERMISSION_LABELS: Record<string, string> = {
  'org.manage': '组织设置与能力登记',
  'org.members.manage': '成员与岗位管理',
  'org.billing.view': '查看账单',
  'org.billing.manage': '管理账单',
  'workspace.create': '创建工作区',
  'workspace.edit': '修改工作区',
  'workspace.delete': '删除工作区',
  'agent.edit': '编辑智能体',
  'agent.publish': '发布智能体',
  'channel.manage': '渠道管理',
  'task.manage': '管理定时任务',
  'memory.manage': '管理工作区记忆',
  'usage.view': '查看用量数据',
  'workspace.use': '使用工作区',
  'agent.use': '使用智能体',
};

const ORG_PERMISSION_GROUPS: Record<string, string> = {
  'org.': '组织',
  'workspace.': '工作区',
  'agent.': '智能体',
  'channel.': '渠道',
  'task.': '任务',
  'memory.': '记忆',
  'usage.': '数据',
};

export function orgPermissionLabel(permission: string): string {
  return ORG_PERMISSION_LABELS[permission] ?? permission;
}

export function orgPermissionGroup(permission: string): string {
  const prefix = Object.keys(ORG_PERMISSION_GROUPS).find((candidate) =>
    permission.startsWith(candidate),
  );
  return prefix ? ORG_PERMISSION_GROUPS[prefix] : '其他';
}

/** Group permissions for the role editor while preserving server order. */
export function groupOrgPermissions(
  permissions: readonly string[],
): Array<{ group: string; permissions: string[] }> {
  const groups: Array<{ group: string; permissions: string[] }> = [];
  for (const permission of permissions) {
    const group = orgPermissionGroup(permission);
    const existing = groups.find((candidate) => candidate.group === group);
    if (existing) existing.permissions.push(permission);
    else groups.push({ group, permissions: [permission] });
  }
  return groups;
}

export function orgRoleLabel(role: {
  key: string;
  name: string;
  is_builtin: boolean;
}): string {
  if (role.is_builtin) {
    return role.key === 'owner' ? '店长' : role.name;
  }
  return role.name;
}
