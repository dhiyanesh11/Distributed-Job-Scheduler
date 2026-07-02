import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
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

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());

// Request logging middleware
app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// Health check
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'OK', timestamp: new Date() });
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

app.get('/api/dashboard/stats', authenticateToken as any, getStats as any);
app.get('/api/dashboard/workers', authenticateToken as any, getWorkers as any);

// Server-Sent Events (SSE) streaming endpoint
let sseClients: any[] = [];
const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret-key-123';

app.get('/api/dashboard/stream', (req: Request, res: Response) => {
  const token = req.query.token as string;
  const projectId = req.query.projectId as string;

  if (!token || !projectId) {
    return res.status(400).json({ error: 'Token and projectId are required' });
  }

  jwt.verify(token, JWT_SECRET, (err: any) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid token' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const client = { id: Date.now(), res, projectId };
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
