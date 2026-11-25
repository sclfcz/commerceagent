import { describe, expect, test } from 'vitest';

import {
  capabilityGrantCovers,
  normalizeCapabilityGrantList,
  normalizeOrgCapabilityRef,
  orgCapabilityRefToSdkToolName,
  parseOrgCapabilityRef,
} from '../src/org-capability-refs.js';

describe('organization capability references', () => {
  test('parses the one canonical format', () => {
    expect(parseOrgCapabilityRef('skill:writer')).toMatchObject({
      ref: 'skill:writer',
      kind: 'skill',
      managedKind: 'skill',
      wildcard: false,
      id: 'writer',
    });
    expect(parseOrgCapabilityRef(' host_skill:deploy ')).toMatchObject({
      ref: 'host_skill:deploy',
      kind: 'host_skill',
    });
    expect(parseOrgCapabilityRef('mcp:system:orders')).toMatchObject({
      ref: 'mcp:system:orders',
      kind: 'mcp_server',
      scope: 'system',
      id: 'orders',
    });
    expect(parseOrgCapabilityRef('mcp:user:crm#list_orders')).toMatchObject({
      ref: 'mcp:user:crm#list_orders',
      kind: 'mcp_tool',
      scope: 'user',
      id: 'crm',
      toolName: 'list_orders',
    });
    expect(parseOrgCapabilityRef('skill:*')).toMatchObject({
      ref: 'skill:*',
      wildcard: true,
    });
    expect(parseOrgCapabilityRef('mcp:*')).toMatchObject({
      ref: 'mcp:*',
      wildcard: true,
    });
  });

  test('rejects a second reference format and malformed ids', () => {
    for (const raw of [
      'system:orders',
      'user:orders',
      'tool:list_orders',
      'mcp:orders',
      'mcp:global:orders',
      'mcp:user:',
      'mcp:user:crm#',
      'mcp:user:crm#bad tool',
      'skill:bad id',
      '*',
      '',
      null,
      42,
    ]) {
      expect(parseOrgCapabilityRef(raw)).toBeNull();
    }
    expect(normalizeOrgCapabilityRef('system:orders')).toBeNull();
  });

  test('maps a tool reference to its SDK tool name', () => {
    expect(orgCapabilityRefToSdkToolName('mcp:user:crm#list_orders')).toBe(
      'mcp__crm__list_orders',
    );
    expect(orgCapabilityRefToSdkToolName('mcp:system:orders#submit')).toBe(
      'mcp__orders__submit',
    );
    expect(orgCapabilityRefToSdkToolName('mcp:user:crm')).toBeNull();
    expect(orgCapabilityRefToSdkToolName('skill:writer')).toBeNull();
  });

  test('grant coverage follows the documented hierarchy', () => {
    expect(capabilityGrantCovers('skill:*', 'skill:writer')).toBe(true);
    expect(capabilityGrantCovers('skill:writer', 'skill:writer')).toBe(true);
    expect(capabilityGrantCovers('skill:writer', 'skill:other')).toBe(false);
    expect(capabilityGrantCovers('host_skill:*', 'skill:writer')).toBe(false);
    expect(capabilityGrantCovers('mcp:*', 'mcp:user:crm#list')).toBe(true);
    expect(capabilityGrantCovers('mcp:user:crm', 'mcp:user:crm#list')).toBe(
      true,
    );
    expect(capabilityGrantCovers('mcp:user:crm', 'mcp:system:crm')).toBe(false);
    expect(
      capabilityGrantCovers('mcp:user:crm#list', 'mcp:user:crm#other'),
    ).toBe(false);
    expect(capabilityGrantCovers('system:crm', 'mcp:user:crm')).toBe(false);
  });

  test('normalizes grant lists by dropping invalid entries', () => {
    expect(
      normalizeCapabilityGrantList([
        'skill:b',
        'skill:a',
        'skill:a',
        'system:x',
        'mcp:user:crm#list',
      ]),
    ).toEqual(['mcp:user:crm#list', 'skill:a', 'skill:b']);
    expect(normalizeCapabilityGrantList(null)).toEqual([]);
  });
});
