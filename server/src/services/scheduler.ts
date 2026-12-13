import prisma from '../db';
import parser from 'cron-parser';

export class SchedulerService {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  public start(intervalMs = 2000) {
    if (this.isRunning) return;
    this.isRunning = true;
    console.log('Scheduler Service started...');
    this.run();
    this.timer = setInterval(() => this.run(), intervalMs);
  }

  public stop() {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    console.log('Scheduler Service stopped.');
  }

  private async run() {
    try {
      const now = new Date();

      // Reclaim work abandoned by a crashed worker. The conditional update makes
      // recovery safe when more than one scheduler process is running.
      const expiredLeases = await prisma.job.findMany({
        where: { status: { in: ['CLAIMED', 'RUNNING'] }, leaseUntil: { lte: now } },
      });
      for (const job of expiredLeases) {
        const nextAttempt = job.retryCount + 1;
        const exhausted = nextAttempt > job.maxRetries;
        const recovered = await prisma.job.updateMany({
          where: { id: job.id, status: { in: ['CLAIMED', 'RUNNING'] }, leaseUntil: { lte: now } },
          data: {
            status: exhausted ? 'FAILED' : 'SCHEDULED',
            retryCount: exhausted ? job.retryCount : nextAttempt,
            runAt: exhausted ? null : new Date(now.getTime() + 1_000),
            claimedByWorkerId: null,
            claimToken: null,
            leaseUntil: null,
            ...(exhausted ? { failureSummary: 'Worker lease expired and retry limit was reached.' } : {}),
          },
        });
        if (recovered.count) {
          await prisma.jobLog.create({
            data: {
              jobId: job.id,
              level: exhausted ? 'ERROR' : 'WARN',
              message: exhausted
                ? 'Worker lease expired; retry limit reached and job marked FAILED.'
                : `Worker lease expired; task returned to retry queue (attempt ${nextAttempt}).`,
            },
          });
        }
      }

      // Find all scheduled jobs whose run time has passed
      const overdueJobs = await prisma.job.findMany({
        where: {
          status: 'SCHEDULED',
          runAt: { lte: now },
        },
        include: {
          queue: true,
        },
      });

      if (overdueJobs.length === 0) return;

      for (const job of overdueJobs) {
        // If queue is PAUSED, we don't queue the jobs yet, but for cron we might still schedule the next run
        if (job.queue.status === 'PAUSED') {
          continue;
        }

        if (job.type === 'RECURRING') {
          if (!job.cronExpression) continue;
          try {
            const interval = parser.parseExpression(job.cronExpression);
            const nextRun = interval.next().toDate();

            // 1. Spawning the executable job run
            const newJob = await prisma.job.create({
              data: {
                queueId: job.queueId,
                type: 'IMMEDIATE', // executed immediately
                status: 'QUEUED',
                payload: job.payload,
                maxRetries: job.maxRetries,
              },
            });

            // 2. Advance the scheduled job to the next runAt time
            await prisma.job.update({
              where: { id: job.id },
              data: { runAt: nextRun },
            });

            // Log both occurrences
            await prisma.jobLog.create({
              data: {
                jobId: job.id,
                level: 'INFO',
                message: `Recurring cron triggered. Created execution job ${newJob.id}. Next run scheduled at ${nextRun.toISOString()}.`,
              },
            });

            await prisma.jobLog.create({
              data: {
                jobId: newJob.id,
                level: 'INFO',
                message: `Job spawned via recurring cron schedule (Parent ID: ${job.id}).`,
              },
            });

          } catch (cronErr: any) {
            // If cron parsing fails, fail the recurring job definition
            await prisma.job.update({
              where: { id: job.id },
              data: { status: 'FAILED' },
            });
            await prisma.jobLog.create({
              data: {
                jobId: job.id,
                level: 'ERROR',
                message: `Recurring job failed to schedule next run: ${cronErr.message}. Status set to FAILED.`,
              },
            });
          }
        } else {
          // Standard DELAYED or SCHEDULED job. Move to QUEUED.
          await prisma.job.update({
            where: { id: job.id },
            data: { status: 'QUEUED' },
          });

          await prisma.jobLog.create({
            data: {
              jobId: job.id,
              level: 'INFO',
              message: `Scheduled run time reached. Moving job to QUEUED status.`,
            },
          });
        }
      }
    } catch (err) {
      console.error('Error in scheduler daemon:', err);
    }
  }
}

export const schedulerService = new SchedulerService();
