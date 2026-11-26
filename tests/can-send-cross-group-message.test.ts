import { describe, expect, test, vi } from 'vitest';

import { canSendCrossGroupMessage } from '../src/cross-group-acl.js';
import { resolveIpcDeliveryTargetGroup } from '../src/ipc-delivery-routing.js';
import type { RegisteredGroup } from '../src/types.js';

/**
 * Regression tests for the cross-group ACL helper in src/cross-group-acl.ts.
 *
 * The 4 branches:
 *  1. admin home → always allowed
 *  2. target.folder === sourceFolder (same workspace)
 *  3. member home + same created_by (cross-workspace, same user)
 *  4. target.target_main_jid → bound workspace folder === sourceFolder
 *     (added in f93d922 — without this, agent in non-home sub-workspaces
 *      could not reply to its IM channel after agent-runner started
 *      rewriting ctx.chatJid to the IM source jid)
 *
 * Mutation checks (run by QA): removing branch 4 should turn the
 * "bound IM jid" cases red. Flipping `bound?.folder === sourceFolder`
 * to `===` against anything else should also fail.
 */

function makeGroup(partial: Partial<RegisteredGroup>): RegisteredGroup {
  return {
    name: partial.name ?? 'g',
    folder: partial.folder ?? 'f',
    added_at: '2026-01-01T00:00:00Z',
    ...partial,
  };
}

describe('canSendCrossGroupMessage', () => {
  test('admin home gets no cross-organization bypass', () => {
    const target = makeGroup({ folder: 'other', created_by: 'someoneelse' });
    expect(
      canSendCrossGroupMessage(
        true,
        true,
        'main',
        undefined,
        target,
        () => undefined,
        false,
        true,
      ),
    ).toBe(false);
  });

  test('a same-organization target still needs a real delivery path', () => {
    const source = makeGroup({ folder: 'main', created_by: 'u1' });
    const target = makeGroup({ folder: 'main', created_by: 'someoneelse' });
    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'main',
        source,
        target,
        () => undefined,
        true,
      ),
    ).toBe(true);
    const unrelated = makeGroup({ folder: 'other', created_by: 'someoneelse' });
    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'main',
        source,
        unrelated,
        () => undefined,
        true,
      ),
    ).toBe(false);
  });

  test('non-home group can send to a target sharing the same folder', () => {
    const source = makeGroup({ folder: 'flow-x', created_by: 'u1' });
    const target = makeGroup({ folder: 'flow-x', created_by: 'u1' });
    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'flow-x',
        source,
        target,
        () => undefined,
        true,
      ),
    ).toBe(true);
  });

  test('member home can send to a target created by the same user', () => {
    const source = makeGroup({ folder: 'home-u1', created_by: 'u1' });
    const target = makeGroup({ folder: 'flow-x', created_by: 'u1' });
    expect(
      canSendCrossGroupMessage(
        false,
        true,
        'home-u1',
        source,
        target,
        () => undefined,
        true,
      ),
    ).toBe(true);
  });

  test('non-home + different folder + different owner → denied', () => {
    const source = makeGroup({ folder: 'flow-x', created_by: 'u1' });
    const target = makeGroup({ folder: 'flow-y', created_by: 'u2' });
    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'flow-x',
        source,
        target,
        () => undefined,
        true,
      ),
    ).toBe(false);
  });

  // Branch 4: the f93d922 fix. Sub-workspace flow-x is bound to an IM
  // chat (qq:c2c:xxx) via target_main_jid; replies must succeed.
  test('IM chat bound to source workspace via target_main_jid → allowed', () => {
    const source = makeGroup({ folder: 'flow-x', created_by: 'u1' });
    // The IM "group" entry has target_main_jid pointing at the workspace's
    // web jid. The lookup resolves that jid to the bound workspace whose
    // folder matches sourceFolder.
    const imTarget = makeGroup({
      folder: 'main', // home folder of admin (where IM messages land)
      target_main_jid: 'web:flow-x',
    });
    const lookupGroup = vi.fn((jid: string) =>
      jid === 'web:flow-x'
        ? makeGroup({ folder: 'flow-x', created_by: 'u1' })
        : undefined,
    );
    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'flow-x',
        source,
        imTarget,
        lookupGroup,
        true,
      ),
    ).toBe(true);
    expect(lookupGroup).toHaveBeenCalledWith('web:flow-x');
  });

  test('Feishu native topic route inherits its bound conversation ACL', () => {
    const source = makeGroup({ folder: 'flow-x', created_by: 'u1' });
    const topicRoute =
      'feishu:oc_topic#thread:omt_current#root:om_current_root';
    const imTarget = makeGroup({
      folder: 'main',
      target_main_jid: 'web:flow-x',
    });
    const lookupGroup = vi.fn((jid: string) => {
      if (jid === 'feishu:oc_topic') return imTarget;
      if (jid === 'web:flow-x') {
        return makeGroup({ folder: 'flow-x', created_by: 'u1' });
      }
      return undefined;
    });
    const resolvedTarget = resolveIpcDeliveryTargetGroup(
      topicRoute,
      lookupGroup,
    );

    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'flow-x',
        source,
        resolvedTarget,
        lookupGroup,
        true,
      ),
    ).toBe(true);
    expect(lookupGroup).toHaveBeenCalledWith('feishu:oc_topic');
  });

  test('IM chat bound to a DIFFERENT workspace → denied', () => {
    const source = makeGroup({ folder: 'flow-x', created_by: 'u1' });
    const imTarget = makeGroup({
      folder: 'main',
      target_main_jid: 'web:flow-y',
    });
    const lookupGroup = vi.fn((jid: string) =>
      jid === 'web:flow-y'
        ? makeGroup({ folder: 'flow-y', created_by: 'u2' })
        : undefined,
    );
    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'flow-x',
        source,
        imTarget,
        lookupGroup,
        true,
      ),
    ).toBe(false);
  });

  test('target_main_jid points to an unknown jid → denied', () => {
    const source = makeGroup({ folder: 'flow-x', created_by: 'u1' });
    const imTarget = makeGroup({
      folder: 'main',
      target_main_jid: 'web:does-not-exist',
    });
    const lookupGroup = vi.fn(() => undefined);
    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'flow-x',
        source,
        imTarget,
        lookupGroup,
        true,
      ),
    ).toBe(false);
  });

  test('undefined target → denied (regardless of source flags)', () => {
    expect(
      canSendCrossGroupMessage(
        false,
        false,
        'flow-x',
        undefined,
        undefined,
        () => undefined,
        true,
      ),
    ).toBe(false);
  });
});
