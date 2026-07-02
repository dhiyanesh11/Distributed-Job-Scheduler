import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import prisma from '../db';
import parser from 'cron-parser';

export const createJob = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { queueId, type, payload, delaySeconds, runAt, cronExpression, batchName, batchPayloads, dependsOnJobId } = req.body;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (!queueId) return res.status(400).json({ error: 'queueId is required' });

    if (dependsOnJobId) {
      const parentJob = await prisma.job.findUnique({ where: { id: dependsOnJobId } });
      if (!parentJob) {
        return res.status(400).json({ error: `Dependent job ID "${dependsOnJobId}" does not exist` });
      }
    }

    // Verify queue ownership via project
    const queue = await prisma.queue.findUnique({
      where: { id: queueId },
      include: { project: true, retryPolicy: true },
    });

    if (!queue || queue.project.ownerId !== userId) {
      return res.status(404).json({ error: 'Queue not found or unauthorized' });
    }

    const maxRetries = queue.retryPolicy?.maxRetries ?? 3;
    const stringifiedPayload = typeof payload === 'string' ? payload : JSON.stringify(payload || {});

    // 1. Recurring Job (Cron)
    if (type === 'RECURRING') {
      if (!cronExpression) {
        return res.status(400).json({ error: 'cronExpression is required for RECURRING jobs' });
      }
      try {
        const interval = parser.parseExpression(cronExpression);
        const nextRun = interval.next().toDate();

        const job = await prisma.job.create({
          data: {
            queueId,
            type: 'RECURRING',
            status: 'SCHEDULED',
            payload: stringifiedPayload,
            cronExpression,
            runAt: nextRun,
            maxRetries,
          },
        });

        // Add a log entry
        await prisma.jobLog.create({
          data: {
            jobId: job.id,
            level: 'INFO',
            message: `Recurring job initialized with cron "${cronExpression}". First run scheduled at ${nextRun.toISOString()}.`,
          },
        });

        return res.status(201).json(job);
      } catch (err: any) {
        return res.status(400).json({ error: `Invalid cron expression: ${err.message}` });
      }
    }

    // 2. Batch Jobs
    if (type === 'BATCH') {
      if (!batchPayloads || !Array.isArray(batchPayloads) || batchPayloads.length === 0) {
        return res.status(400).json({ error: 'batchPayloads array is required and must not be empty' });
      }

      const batch = await prisma.batch.create({
        data: {
          name: batchName || `Batch-${new Date().toISOString()}`,
          status: 'PENDING',
          totalJobs: batchPayloads.length,
        },
      });

      const jobsData = batchPayloads.map((p) => ({
        queueId,
        type: 'BATCH',
        status: 'QUEUED',
        payload: typeof p === 'string' ? p : JSON.stringify(p),
        maxRetries,
        batchId: batch.id,
      }));

      // In SQLite/Prisma we can createMany
      await prisma.job.createMany({
        data: jobsData,
      });

      const createdJobs = await prisma.job.findMany({
        where: { batchId: batch.id },
      });

      // Write logs for batch
      await Promise.all(
        createdJobs.map((j) =>
          prisma.jobLog.create({
            data: {
              jobId: j.id,
              level: 'INFO',
              message: `Job created as part of Batch "${batch.name}" (ID: ${batch.id})`,
            },
          })
        )
      );

      return res.status(201).json({ batch, jobs: createdJobs });
    }

    // 3. Single Job (Immediate, Delayed, Scheduled)
    let jobRunAt: Date | null = null;
    let initialStatus = 'QUEUED';

    if (type === 'DELAYED') {
      const delay = delaySeconds ? parseInt(delaySeconds) : 0;
      jobRunAt = new Date(Date.now() + delay * 1000);
      initialStatus = 'SCHEDULED';
    } else if (type === 'SCHEDULED') {
      if (!runAt) return res.status(400).json({ error: 'runAt timestamp is required for SCHEDULED jobs' });
      jobRunAt = new Date(runAt);
      if (jobRunAt.getTime() > Date.now()) {
        initialStatus = 'SCHEDULED';
      }
    }

    const job = await prisma.job.create({
      data: {
        queueId,
        type: type || 'IMMEDIATE',
        status: initialStatus,
        payload: stringifiedPayload,
        runAt: jobRunAt,
        maxRetries,
        dependsOnJobId: dependsOnJobId || null,
      },
    });

    await prisma.jobLog.create({
      data: {
        jobId: job.id,
        level: 'INFO',
        message: `Job created of type ${type || 'IMMEDIATE'}. Status: ${initialStatus}.`,
      },
    });

    return res.status(201).json(job);
  } catch (error) {
    console.error('createJob error:', error);
    return res.status(500).json({ error: 'Failed to create job' });
  }
};

export const getJobs = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { projectId, queueId, status, type, search, page = '1', limit = '10' } = req.query;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const pageNum = parseInt(page as string);
    const limitNum = parseInt(limit as string);
    const skip = (pageNum - 1) * limitNum;

    // Filter build
    const whereClause: any = {};

    if (queueId) {
      whereClause.queueId = queueId as string;
    } else if (projectId) {
      whereClause.queue = {
        projectId: projectId as string,
        project: { ownerId: userId },
      };
    } else {
      // Find jobs across all user's projects
      whereClause.queue = {
        project: { ownerId: userId },
      };
    }

    if (status) {
      whereClause.status = status as string;
    }

    if (type) {
      whereClause.type = type as string;
    }

    if (search) {
      whereClause.OR = [
        { id: { contains: search as string } },
        { payload: { contains: search as string } },
      ];
    }

    const [jobs, total] = await Promise.all([
      prisma.job.findMany({
        where: whereClause,
        include: {
          queue: {
            select: { name: true },
          },
          worker: {
            select: { name: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limitNum,
      }),
      prisma.job.count({ where: whereClause }),
    ]);

    return res.json({
      jobs,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    console.error('getJobs error:', error);
    return res.status(500).json({ error: 'Failed to retrieve jobs' });
  }
};

export const getJobDetails = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const job = await prisma.job.findUnique({
      where: { id },
      include: {
        queue: {
          include: { project: true, retryPolicy: true },
        },
        executions: {
          orderBy: { startedAt: 'desc' },
        },
        logs: {
          orderBy: { timestamp: 'asc' },
        },
        worker: true,
      },
    });

    if (!job || job.queue.project.ownerId !== userId) {
      return res.status(404).json({ error: 'Job not found or unauthorized' });
    }

    return res.json(job);
  } catch (error) {
    console.error('getJobDetails error:', error);
    return res.status(500).json({ error: 'Failed to retrieve job details' });
  }
};

export const retryJob = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (req.user?.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Forbidden: Admin role required for retries' });
    }

    const job = await prisma.job.findUnique({
      where: { id },
      include: {
        queue: {
          include: { project: true },
        },
      },
    });

    if (!job || job.queue.project.ownerId !== userId) {
      return res.status(404).json({ error: 'Job not found or unauthorized' });
    }

    if (job.status !== 'FAILED' && job.status !== 'CANCELLED') {
      return res.status(400).json({ error: 'Only failed or cancelled jobs can be retried' });
    }

    // Reset status to QUEUED
    const updatedJob = await prisma.job.update({
      where: { id },
      data: {
        status: 'QUEUED',
        retryCount: 0,
        runAt: null,
        claimedByWorkerId: null,
        claimToken: null,
      },
    });

    await prisma.jobLog.create({
      data: {
        jobId: job.id,
        level: 'INFO',
        message: 'Job manual retry triggered. Status set to QUEUED.',
      },
    });

    return res.json(updatedJob);
  } catch (error) {
    console.error('retryJob error:', error);
    return res.status(500).json({ error: 'Failed to trigger job retry' });
  }
};

export const cancelJob = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (req.user?.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Forbidden: Admin role required to cancel jobs' });
    }

    const job = await prisma.job.findUnique({
      where: { id },
      include: {
        queue: {
          include: { project: true },
        },
      },
    });

    if (!job || job.queue.project.ownerId !== userId) {
      return res.status(404).json({ error: 'Job not found or unauthorized' });
    }

    if (job.status !== 'QUEUED' && job.status !== 'SCHEDULED') {
      return res.status(400).json({ error: 'Only queued or scheduled jobs can be cancelled' });
    }

    const updatedJob = await prisma.job.update({
      where: { id },
      data: {
        status: 'CANCELLED',
      },
    });

    await prisma.jobLog.create({
      data: {
        jobId: job.id,
        level: 'WARN',
        message: 'Job cancelled by user.',
      },
    });

    return res.json(updatedJob);
  } catch (error) {
    console.error('cancelJob error:', error);
    return res.status(500).json({ error: 'Failed to cancel job' });
  }
};
