import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';

export const WEBHOOKS = 'webhooks';
export interface WebhookJob { id: string; deliveryId: string; event: string; payload: unknown }
export const WEBHOOK_ATTEMPTS = 5;

/** A job that used up every attempt and sits in the failed set (the dead-letter list, #317). */
export interface FailedWebhook { id: string; deliveryId: string; event: string; error: string; attemptsMade: number; failedAt: string | null }
export type WebhookRetryResult = 'retried' | 'not_found' | 'not_failed';
export interface WebhookDeadLetters {
  /** Newest first; at most `limit` entries. */
  listFailed(limit?: number): Promise<FailedWebhook[]>;
  /** Moves a failed job back to waiting with a fresh attempt budget. Same job id, so it cannot be queued twice. */
  retry(id: string): Promise<WebhookRetryResult>;
}

/** The parts of a BullMQ queue the dead-letter list reads; tests pass a fake. */
export interface FailedJobSource {
  getFailed(start?: number, end?: number): Promise<Job<WebhookJob>[]>;
  getJob(id: string): Promise<Job<WebhookJob> | undefined>;
}

/**
 * Jobs only reach BullMQ's failed set once they exhaust their attempts (earlier failures are delayed retries),
 * and removeOnFail keeps the newest 5000 of them, so that set is the dead-letter list.
 */
export function deadLetters(queue: FailedJobSource): WebhookDeadLetters {
  return {
    listFailed: async (limit = 100) => {
      const jobs = await queue.getFailed(0, Math.max(0, limit - 1));
      return jobs.filter(Boolean).map((j) => ({
        id: String(j.id),
        deliveryId: j.data?.deliveryId ?? String(j.id),
        event: j.data?.event ?? j.name,
        error: j.failedReason ?? '',
        attemptsMade: j.attemptsMade,
        failedAt: j.finishedOn ? new Date(j.finishedOn).toISOString() : null,
      }));
    },
    retry: async (id) => {
      const job = await queue.getJob(id);
      if (!job) return 'not_found';
      if ((await job.getState()) !== 'failed') return 'not_failed';
      await job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
      return 'retried';
    },
  };
}

export function connection(url: string) {
  // BullMQ requires maxRetriesPerRequest: null for workers
  return new Redis(url, { maxRetriesPerRequest: null });
}

/** Producer side (API). The delivery id is the job id, so a redelivery can never queue twice. */
export function webhookProducer(redisUrl: string) {
  const conn = connection(redisUrl);
  const queue = new Queue<WebhookJob>(WEBHOOKS, { connection: conn });
  return {
    enqueue: async (id: string, event: string, payload: unknown) => {
      await queue.add(event, { id, deliveryId: id, event, payload }, { jobId: id, attempts: WEBHOOK_ATTEMPTS, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 1000, removeOnFail: 5000 });
    },
    ...deadLetters(queue),
    close: async () => { await queue.close(); conn.disconnect(); },
    depth: async () => {
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
      return Object.values(counts).reduce((sum, count) => sum + count, 0);
    },
  };
}

/** Consumer side (worker process). */
export function webhookWorker(redisUrl: string, handle: (job: WebhookJob) => Promise<unknown>, concurrency = 4) {
  const conn = connection(redisUrl);
  const w = new Worker<WebhookJob>(WEBHOOKS, (job: Job<WebhookJob>) => handle(job.data), { connection: conn, concurrency });
  return { worker: w, close: async () => { await w.close(); conn.disconnect(); } };
}
