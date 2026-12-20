import { describe, expect, it, vi } from 'vitest';
import { dispatchWebhook } from './dispatch.js';
import type { DispatchDeps } from './dispatch.js';

describe('dispatchWebhook', () => {
  describe('issues.edited', () => {
    it('updates bounty title and refreshes card on issue title change', async () => {
      const mockDb = {
        bounty: {
          findMany: vi.fn().mockResolvedValue([
            { id: BigInt('1'), criteria: [], status: 'OPEN' },
            { id: BigInt('2'), criteria: [], status: 'DISPUTED' },
          ]),
          updateMany: vi.fn().mockResolvedValue({ count: 2 }),
        },
        auditLog: { create: vi.fn() },
        pullRequest: { findMany: vi.fn().mockResolvedValue([]) },
        $executeRaw: vi.fn(),
      };

      const mockRefreshCard = vi.fn().mockResolvedValue('updated');

      const deps: DispatchDeps = {
        db: mockDb as any,
        commands: {} as any,
        pulls: {} as any,
        refreshCard: mockRefreshCard,
        log: vi.fn(),
      };

      const payload = {
        action: 'edited',
        repository: { id: 100 },
        issue: {
          number: 42,
          title: 'Updated Issue Title',
          body: null,
        },
        sender: { id: 999, login: 'testuser' },
      };

      const result = await dispatchWebhook(deps, 'issues', payload);

      expect(result).toBe('issues.edited:2');
      expect(mockDb.bounty.findMany).toHaveBeenCalled();
      expect(mockDb.bounty.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            issueTitle: 'Updated Issue Title',
          }),
        }),
      );
      expect(mockRefreshCard).toHaveBeenCalledWith(BigInt('1'));
      expect(mockRefreshCard).toHaveBeenCalledWith(BigInt('2'));
    });

    it('ignores issues events that are not edited', async () => {
      const deps: DispatchDeps = {
        db: {} as any,
        commands: {} as any,
        pulls: {} as any,
        refreshCard: vi.fn(),
      };

      const payload = {
        action: 'opened',
        repository: { id: 100 },
        issue: { number: 42, title: 'New Issue', body: null },
      };

      const result = await dispatchWebhook(deps, 'issues', payload);
      expect(result).toBe('ignored');
    });

    it('handles card refresh failures gracefully', async () => {
      const mockDb = {
        bounty: {
          findMany: vi.fn().mockResolvedValue([{ id: BigInt('1'), criteria: [], status: 'OPEN' }]),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        auditLog: { create: vi.fn() },
        pullRequest: { findMany: vi.fn().mockResolvedValue([]) },
        $executeRaw: vi.fn(),
      };

      const mockLog = vi.fn();
      const mockRefreshCard = vi.fn().mockRejectedValue(new Error('GitHub API error'));

      const deps: DispatchDeps = {
        db: mockDb as any,
        commands: {} as any,
        pulls: {} as any,
        refreshCard: mockRefreshCard,
        log: mockLog,
      };

      const payload = {
        action: 'edited',
        repository: { id: 100 },
        issue: {
          number: 42,
          title: 'Updated Title',
          body: null,
        },
      };

      const result = await dispatchWebhook(deps, 'issues', payload);

      expect(result).toBe('issues.edited:1');
      expect(mockLog).toHaveBeenCalledWith(
        'card refresh after issue edit failed',
        expect.objectContaining({
          bountyId: '1',
          error: 'GitHub API error',
        }),
      );
    });
  });
});
