import { describe, expect, it, vi } from 'vitest';
import { handleIssueComment, type CommandDeps, type IssueCommentPayload } from '../github/commands.js';
import { dispatchWebhook, type DispatchDeps } from './dispatch.js';

function makePayload(action: string): IssueCommentPayload & { action: string } {
  return {
    action,
    installation: { id: 42 },
    repository: { id: 100, full_name: 'org/repo' },
    issue: { number: 7, state: 'open' },
    comment: { id: 999, body: '/bounty help', user: { id: 1, login: 'alice', type: 'User' } },
  };
}

function makeDeps() {
  const postComment = vi.fn().mockResolvedValue(1n);
  const findUnique = vi.fn().mockResolvedValue({ active: true });
  const db = { repo: { findUnique } } as unknown as CommandDeps['db'];
  const commands: CommandDeps = {
    db,
    gh: { getPermission: vi.fn().mockResolvedValue('write'), postComment },
    webUrl: 'https://escrow.example',
    tokens: {
      USDC: { address: 'CUSD', min: 1n, max: 1000n },
      XLM: { address: 'CXLM', min: 1n, max: 1000n },
    },
    minDays: 1,
    maxDays: 90,
  };
  const dispatchDeps = {
    db,
    commands,
    pulls: {} as DispatchDeps['pulls'],
    refreshCard: vi.fn(),
  } as DispatchDeps;
  return { commands, dispatchDeps, postComment, findUnique };
}

describe('issue_comment action filtering (#332)', () => {
  it('ignores edited and deleted issue_comment events in dispatchWebhook', async () => {
    const { dispatchDeps, postComment, findUnique } = makeDeps();

    expect(await dispatchWebhook(dispatchDeps, 'issue_comment', makePayload('edited'))).toBe('ignored');
    expect(await dispatchWebhook(dispatchDeps, 'issue_comment', makePayload('deleted'))).toBe('ignored');
    expect(findUnique).not.toHaveBeenCalled();
    expect(postComment).not.toHaveBeenCalled();
  });

  it('ignores edited and deleted actions even when handleIssueComment is called directly', async () => {
    const { commands, postComment } = makeDeps();

    expect(await handleIssueComment(commands, makePayload('edited'))).toBe('ignored:action');
    expect(await handleIssueComment(commands, makePayload('deleted'))).toBe('ignored:action');
    expect(postComment).not.toHaveBeenCalled();
  });

  it('processes created issue_comment commands normally', async () => {
    const { dispatchDeps, postComment } = makeDeps();

    expect(await dispatchWebhook(dispatchDeps, 'issue_comment', makePayload('created'))).toBe('help');
    expect(postComment).toHaveBeenCalledTimes(1);
  });
});
