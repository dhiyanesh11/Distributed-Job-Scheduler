import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import prisma from '../db';

export const getStats = async (req: AuthRequest, res: Response) => {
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

    // 1. Status Counts
    const jobStats = await prisma.job.groupBy({
      by: ['status'],
      where: {
        queue: { projectId: projectId as string },
      },
      _count: true,
    });

    const statusCounts: Record<string, number> = {
      QUEUED: 0,
      SCHEDULED: 0,
      CLAIMED: 0,
      RUNNING: 0,
      COMPLETED: 0,
      FAILED: 0,
      CANCELLED: 0,
    };

    jobStats.forEach((stat) => {
      statusCounts[stat.status] = stat._count;
    });

    // 2. Active Workers (Heartbeat in last 15 seconds)
    const workerThreshold = new Date(Date.now() - 15000);
    let activeWorkersCount = await prisma.worker.count({
      where: {
        status: 'ACTIVE',
        lastHeartbeatAt: { gte: workerThreshold },
      },
    });
    try {
      const engine = await fetch(`${(process.env.ENGINE_URL || 'http://localhost:7000').replace(/\/$/, '')}/internal/workers`, { signal: AbortSignal.timeout(3000) });
      if (engine.ok) {
        const goWorkers = await engine.json() as Array<{ status: string }>;
        activeWorkersCount = goWorkers.filter(worker => worker.status === 'ACTIVE').length;
      }
    } catch { /* retain the legacy worker count while the engine is restarting */ }

    // 3. Execution metrics (last 24 hours)
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recentExecutions = await prisma.jobExecution.findMany({
      where: {
        job: { queue: { projectId: projectId as string } },
        startedAt: { gte: dayAgo },
      },
    });

    let successCount = 0;
    let failedCount = 0;
    let totalDurationMs = 0;

    recentExecutions.forEach((exec) => {
      if (exec.status === 'SUCCESS') {
        successCount++;
        totalDurationMs += exec.durationMs;
      } else if (exec.status === 'FAILED') {
        failedCount++;
      }
    });

    const avgDurationMs = successCount > 0 ? Math.round(totalDurationMs / successCount) : 0;
    const totalExecutions = successCount + failedCount;
    const successRate = totalExecutions > 0 ? Math.round((successCount / totalExecutions) * 100) : 100;

    // 4. Throughput (runs per minute or hour in last 30 minutes, chunked by 5 mins)
    const thirtyMinsAgo = new Date(Date.now() - 30 * 60 * 1000);
    const timelineExecutions = await prisma.jobExecution.findMany({
      where: {
        job: { queue: { projectId: projectId as string } },
        startedAt: { gte: thirtyMinsAgo },
      },
      orderBy: { startedAt: 'asc' },
    });

    // Construct 6 intervals of 5 minutes each
    const intervals: { time: string; success: number; failed: number }[] = [];
    const nowMs = Date.now();
    for (let i = 5; i >= 0; i--) {
      const timeLabel = new Date(nowMs - i * 5 * 60 * 1000);
      const labelStr = timeLabel.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      intervals.push({
        time: labelStr,
        success: 0,
        failed: 0,
      });
    }

    timelineExecutions.forEach((exec) => {
      const execTime = exec.startedAt.getTime();
      // Find matching index
      for (let i = 0; i < 6; i++) {
        const intervalStart = nowMs - (6 - i) * 5 * 60 * 1000;
        const intervalEnd = intervalStart + 5 * 60 * 1000;
        if (execTime >= intervalStart && execTime < intervalEnd) {
          if (exec.status === 'SUCCESS') {
            intervals[i].success++;
          } else {
            intervals[i].failed++;
          }
          break;
        }
      }
    });

    // 5. Get recent job logs for dashboard preview
    const recentLogs = await prisma.jobLog.findMany({
      where: {
        job: { queue: { projectId: projectId as string } },
      },
      include: {
        job: {
          select: {
            id: true,
            type: true,
            queue: { select: { name: true } },
          },
        },
      },
      orderBy: { timestamp: 'desc' },
      take: 8,
    });

    return res.json({
      statusCounts,
      activeWorkersCount,
      metrics: {
        totalExecutions24h: totalExecutions,
        successCount24h: successCount,
        failedCount24h: failedCount,
        successRate24h: successRate,
        avgDurationMs24h: avgDurationMs,
      },
      timeline: intervals,
      recentLogs,
    });
  } catch (error) {
    console.error('getStats error:', error);
    return res.status(500).json({ error: 'Failed to retrieve dashboard stats' });
  }
};

export const getWorkers = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    // Threshold of active worker
    const workerThreshold = new Date(Date.now() - 30000); // 30 seconds

    const workers = await prisma.worker.findMany({
      include: {
        heartbeats: {
          orderBy: { timestamp: 'desc' },
          take: 1,
        },
      },
      orderBy: { name: 'asc' },
    });

    // Map status based on timestamp
    const workersWithStatus = workers.map((worker) => {
      const isActive = worker.status === 'ACTIVE' && worker.lastHeartbeatAt.getTime() >= workerThreshold.getTime();
      return {
        ...worker,
        status: isActive ? 'ACTIVE' : 'INACTIVE',
      };
    });

    return res.json(workersWithStatus);
  } catch (error) {
    console.error('getWorkers error:', error);
    return res.status(500).json({ error: 'Failed to retrieve workers list' });
  }
};
