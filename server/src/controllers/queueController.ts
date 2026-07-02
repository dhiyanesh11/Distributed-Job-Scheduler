import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import prisma from '../db';

export const getQueues = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { projectId } = req.query;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (!projectId) return res.status(400).json({ error: 'projectId is required' });

    // Validate project ownership
    const project = await prisma.project.findFirst({
      where: { id: projectId as string, ownerId: userId },
    });
    if (!project) return res.status(403).json({ error: 'Unauthorized project access' });

    const queues = await prisma.queue.findMany({
      where: { projectId: projectId as string },
      include: {
        retryPolicy: true,
        _count: {
          select: {
            jobs: {
              where: { status: 'QUEUED' },
            },
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    // Get statistics for each queue (e.g. running count, failed count)
    const queuesWithStats = await Promise.all(
      queues.map(async (queue) => {
        const stats = await prisma.job.groupBy({
          by: ['status'],
          where: { queueId: queue.id },
          _count: true,
        });

        const counts: Record<string, number> = {
          QUEUED: 0,
          SCHEDULED: 0,
          CLAIMED: 0,
          RUNNING: 0,
          COMPLETED: 0,
          FAILED: 0,
          CANCELLED: 0,
        };

        stats.forEach((item) => {
          counts[item.status] = item._count;
        });

        return {
          ...queue,
          stats: counts,
        };
      })
    );

    return res.json(queuesWithStats);
  } catch (error) {
    console.error('getQueues error:', error);
    return res.status(500).json({ error: 'Failed to retrieve queues' });
  }
};

export const createQueue = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { name, priority, concurrencyLimit, projectId, retryPolicyId } = req.body;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (req.user?.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Forbidden: Admin role required' });
    }
    if (!name || !projectId) {
      return res.status(400).json({ error: 'Queue name and projectId are required' });
    }

    // Verify project ownership
    const project = await prisma.project.findFirst({
      where: { id: projectId, ownerId: userId },
    });
    if (!project) return res.status(403).json({ error: 'Unauthorized project access' });

    // Check for unique queue name in project
    const existingQueue = await prisma.queue.findFirst({
      where: { projectId, name },
    });
    if (existingQueue) {
      return res.status(400).json({ error: 'A queue with this name already exists in this project' });
    }

    const queue = await prisma.queue.create({
      data: {
        name,
        priority: priority ? parseInt(priority) : 1,
        concurrencyLimit: concurrencyLimit ? parseInt(concurrencyLimit) : 5,
        projectId,
        retryPolicyId: retryPolicyId || null,
      },
      include: {
        retryPolicy: true,
      },
    });

    return res.status(201).json(queue);
  } catch (error) {
    console.error('createQueue error:', error);
    return res.status(500).json({ error: 'Failed to create queue' });
  }
};

export const updateQueue = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;
    const { priority, concurrencyLimit, retryPolicyId } = req.body;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (req.user?.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Forbidden: Admin role required' });
    }

    const queue = await prisma.queue.findUnique({
      where: { id },
      include: { project: true },
    });

    if (!queue || queue.project.ownerId !== userId) {
      return res.status(404).json({ error: 'Queue not found or unauthorized' });
    }

    const updatedQueue = await prisma.queue.update({
      where: { id },
      data: {
        priority: priority !== undefined ? parseInt(priority) : undefined,
        concurrencyLimit: concurrencyLimit !== undefined ? parseInt(concurrencyLimit) : undefined,
        retryPolicyId: retryPolicyId !== undefined ? retryPolicyId : undefined,
      },
      include: {
        retryPolicy: true,
      },
    });

    return res.json(updatedQueue);
  } catch (error) {
    console.error('updateQueue error:', error);
    return res.status(500).json({ error: 'Failed to update queue' });
  }
};

export const toggleQueueStatus = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;
    const { status } = req.body; // "ACTIVE" or "PAUSED"

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (req.user?.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Forbidden: Admin role required' });
    }
    if (status !== 'ACTIVE' && status !== 'PAUSED') {
      return res.status(400).json({ error: 'Invalid status. Must be ACTIVE or PAUSED' });
    }

    const queue = await prisma.queue.findUnique({
      where: { id },
      include: { project: true },
    });

    if (!queue || queue.project.ownerId !== userId) {
      return res.status(404).json({ error: 'Queue not found or unauthorized' });
    }

    const updatedQueue = await prisma.queue.update({
      where: { id },
      data: { status },
    });

    return res.json(updatedQueue);
  } catch (error) {
    console.error('toggleQueueStatus error:', error);
    return res.status(500).json({ error: 'Failed to update queue status' });
  }
};

export const getRetryPolicies = async (_req: AuthRequest, res: Response) => {
  try {
    const policies = await prisma.retryPolicy.findMany({
      orderBy: { name: 'asc' },
    });
    return res.json(policies);
  } catch (error) {
    console.error('getRetryPolicies error:', error);
    return res.status(500).json({ error: 'Failed to retrieve retry policies' });
  }
};

export const createRetryPolicy = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user?.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Forbidden: Admin role required' });
    }
    const { name, strategy, delaySeconds, maxRetries } = req.body;

    if (!name || !strategy) {
      return res.status(400).json({ error: 'Name and strategy (FIXED, LINEAR, EXPONENTIAL) are required' });
    }

    const policy = await prisma.retryPolicy.create({
      data: {
        name,
        strategy,
        delaySeconds: delaySeconds ? parseInt(delaySeconds) : 5,
        maxRetries: maxRetries ? parseInt(maxRetries) : 3,
      },
    });

    return res.status(201).json(policy);
  } catch (error) {
    console.error('createRetryPolicy error:', error);
    return res.status(500).json({ error: 'Failed to create retry policy' });
  }
};
