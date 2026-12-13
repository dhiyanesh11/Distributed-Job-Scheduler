import './config';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import prisma from './db';
import { rateLimiter } from './middleware/rateLimiter';
import { register, login } from './controllers/authController';
import { getProjects, createProject, deleteProject } from './controllers/projectController';
import { getQueues, createQueue, updateQueue, toggleQueueStatus, getRetryPolicies, createRetryPolicy } from './controllers/queueController';
import { createJob, getJobs, getJobDetails, retryJob, cancelJob } from './controllers/jobController';
import { getStats, getWorkers } from './controllers/dashboardController';
import { authenticateToken } from './middleware/auth';
import { schedulerService } from './services/scheduler';
import { submitWorkflow, listWorkflows, getWorkflow, getWorkflowEvents, cancelWorkflow, listOrchestratorWorkers } from './controllers/workflowController';
import { JWT_SECRET } from './config';

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173' }));
app.use(express.json({ limit: '20mb' }));

// Request logging middleware
app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// Health check
app.get('/health', async (_req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const engine = await fetch(`${(process.env.ENGINE_URL || 'http://localhost:7000').replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(3000) });
    if (!engine.ok) throw new Error('workflow engine unhealthy');
    return res.json({ status: 'OK', timestamp: new Date() });
  } catch {
    return res.status(503).json({ status: 'DEGRADED', timestamp: new Date() });
  }
});

// Public Auth routes
app.post('/api/auth/register', register);
app.post('/api/auth/login', login);

// Protected routes (require token)
app.get('/api/projects', authenticateToken as any, getProjects as any);
app.post('/api/projects', authenticateToken as any, createProject as any);
app.delete('/api/projects/:id', authenticateToken as any, deleteProject as any);

app.get('/api/queues', authenticateToken as any, getQueues as any);
app.post('/api/queues', authenticateToken as any, createQueue as any);
app.put('/api/queues/:id', authenticateToken as any, updateQueue as any);
app.put('/api/queues/:id/status', authenticateToken as any, toggleQueueStatus as any);
app.get('/api/queues/policies', authenticateToken as any, getRetryPolicies as any);
app.post('/api/queues/policies', authenticateToken as any, createRetryPolicy as any);

app.post('/api/jobs', authenticateToken as any, rateLimiter as any, createJob as any);
app.get('/api/jobs', authenticateToken as any, getJobs as any);
app.get('/api/jobs/:id', authenticateToken as any, getJobDetails as any);
app.post('/api/jobs/:id/retry', authenticateToken as any, retryJob as any);
app.post('/api/jobs/:id/cancel', authenticateToken as any, cancelJob as any);

app.post('/api/workflows', authenticateToken as any, rateLimiter as any, submitWorkflow as any);
app.get('/api/workflows', authenticateToken as any, listWorkflows as any);
app.get('/api/workflows/:id', authenticateToken as any, getWorkflow as any);
app.get('/api/workflows/:id/events', authenticateToken as any, getWorkflowEvents as any);
app.post('/api/workflows/:id/cancel', authenticateToken as any, cancelWorkflow as any);
app.get('/api/workers', authenticateToken as any, listOrchestratorWorkers as any);

app.get('/api/dashboard/stats', authenticateToken as any, getStats as any);
app.get('/api/dashboard/workers', authenticateToken as any, getWorkers as any);

// Server-Sent Events (SSE) streaming endpoint
let sseClients: any[] = [];
let nextSseClientId = 1;
app.get('/api/dashboard/stream', (req: Request, res: Response) => {
  const token = req.query.token as string;
  const projectId = req.query.projectId as string;

  if (!token || !projectId) {
    return res.status(400).json({ error: 'Token and projectId are required' });
  }

  jwt.verify(token, JWT_SECRET, async (err: any, decoded: any) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid token' });
    }

    try {
      const project = await prisma.project.findFirst({ where: { id: projectId, ownerId: decoded.userId }, select: { id: true } });
      if (!project) return res.status(404).json({ error: 'Project not found' });
    } catch {
      return res.status(503).json({ error: 'Project authorization is unavailable' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const client = { id: nextSseClientId++, res, projectId };
    sseClients.push(client);

    // Initial ping connection message
    res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);

    req.on('close', () => {
      sseClients = sseClients.filter(c => c.id !== client.id);
    });
  });
});

// Periodic execution and logs ticker to trigger push refreshes
let lastEventCount = 0;
if (process.env.NODE_ENV !== 'test') {
  setInterval(async () => {
    try {
      if (sseClients.length === 0) return;
      const [execCount, logCount] = await Promise.all([
        prisma.jobExecution.count(),
        prisma.jobLog.count()
      ]);
      const total = execCount + logCount;
      if (total !== lastEventCount) {
        lastEventCount = total;
        const activeProjects = [...new Set(sseClients.map(c => c.projectId))];
        activeProjects.forEach(pid => {
          sseClients.filter(c => c.projectId === pid).forEach(c => {
            c.res.write(`data: ${JSON.stringify({ type: 'refresh' })}\n\n`);
          });
        });
      }
    } catch (e) {
      // ignore db errors on ticker
    }
  }, 1200);
}

// Fallback Error Handler
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[Unhandled Error]:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Start server
let server: any;
if (process.env.NODE_ENV !== 'test') {
  server = app.listen(PORT, () => {
    console.log(`Express server listening on http://localhost:${PORT}`);
    
    // Start the background job scheduler daemon
    schedulerService.start(2000);
  });
}

// Graceful Express shutdown
const shutdown = () => {
  console.log('Stopping scheduler service...');
  schedulerService.stop();
  if (server) {
    server.close(() => {
      console.log('Express server closed.');
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

export default app; // For automated tests
