import type { OrgCapabilityRisk } from '../../stores/org';

export function orgErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

export function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    Number((err as { status?: unknown }).status) === 404
  );
}

export const RISK_LABELS: Record<OrgCapabilityRisk, string> = {
  read: '只读',
  write: '写操作',
  money: '资金',
};

export function riskBadgeClass(risk: OrgCapabilityRisk): string {
  switch (risk) {
    case 'money':
      // Money-moving capabilities stay visually loud on the registry page.
      return 'border-rose-200 bg-rose-600 text-white shadow-[0_2px_8px_rgba(225,29,72,0.35)]';
    case 'write':
      return 'border-amber-200 bg-amber-50 text-amber-700';
    default:
      return 'border-border bg-muted text-muted-foreground';
  }
}

export function riskRank(risk: OrgCapabilityRisk): number {
  return risk === 'money' ? 0 : risk === 'write' ? 1 : 2;
}

export function formatOrgDate(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  return new Date(timestamp).toLocaleString('zh-CN');
}
