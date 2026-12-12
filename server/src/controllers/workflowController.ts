import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import prisma from '../db';

const engineURL = () => (process.env.ENGINE_URL || 'http://localhost:7000').replace(/\/$/, '');

export const listOrchestratorWorkers = async (_req: AuthRequest, res: Response) => {
  try {
    const result = await engineRequest('/internal/workers');
    if (result.status !== 200) return res.status(result.status).json(result.data);
    const workers = (Array.isArray(result.data) ? result.data : []).map((worker: any) => ({
      id: worker.id,
      name: worker.name,
      hostname: worker.hostname,
      status: worker.status,
      runningJobsCount: worker.runningJobs,
      concurrency: worker.concurrency,
      heartbeats: [],
    }));
    return res.json(workers);
  } catch (error) { console.error('listOrchestratorWorkers error:', error); return res.status(503).json({ error: 'Workflow engine is unavailable' }); }
};

async function engineRequest(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(`${engineURL()}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  const text = await response.text();
  let data: any = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: 'Invalid response from workflow engine' }; }
  return { status: response.status, data };
}

async function ownsProject(projectId: string, userId: string) {
  return Boolean(await prisma.project.findFirst({ where: { id: projectId, ownerId: userId }, select: { id: true } }));
}

export const submitWorkflow = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { projectId, name, tasks } = req.body;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (req.user?.role !== 'ADMIN') return res.status(403).json({ error: 'Admin role required to submit workflows' });
    if (typeof projectId !== 'string' || typeof name !== 'string' || !Array.isArray(tasks)) return res.status(400).json({ error: 'projectId, name, and tasks are required' });
    if (!await ownsProject(projectId, userId)) return res.status(404).json({ error: 'Project not found or unauthorized' });
    const key = String(req.header('Idempotency-Key') || req.body.idempotencyKey || '').trim();
    if (!key) return res.status(400).json({ error: 'Idempotency-Key header is required' });
    const result = await engineRequest('/internal/workflows', 'POST', { projectId, name, tasks, idempotencyKey: key });
    return res.status(result.status).json(result.data);
  } catch (error) {
    console.error('submitWorkflow error:', error);
    return res.status(503).json({ error: 'Workflow engine is unavailable' });
  }
};

export const listWorkflows = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId; const projectId = String(req.query.projectId || '');
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (!projectId || !await ownsProject(projectId, userId)) return res.status(404).json({ error: 'Project not found or unauthorized' });
    const result = await engineRequest(`/internal/workflows?projectId=${encodeURIComponent(projectId)}`);
    return res.status(result.status).json(result.data);
  } catch (error) { console.error('listWorkflows error:', error); return res.status(503).json({ error: 'Workflow engine is unavailable' }); }
};

export const getWorkflow = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId; if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const result = await engineRequest(`/internal/workflows/${encodeURIComponent(req.params.id)}`);
    if (result.status !== 200) return res.status(result.status).json(result.data);
    if (!await ownsProject(String(result.data.projectId), userId)) return res.status(404).json({ error: 'Workflow not found' });
    return res.json(result.data);
  } catch (error) { console.error('getWorkflow error:', error); return res.status(503).json({ error: 'Workflow engine is unavailable' }); }
};

export const getWorkflowEvents = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId; if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const workflow = await engineRequest(`/internal/workflows/${encodeURIComponent(req.params.id)}`);
    if (workflow.status !== 200) return res.status(workflow.status).json(workflow.data);
    if (!await ownsProject(String(workflow.data.projectId), userId)) return res.status(404).json({ error: 'Workflow not found' });
    const result = await engineRequest(`/internal/workflows/${encodeURIComponent(req.params.id)}/events`);
    return res.status(result.status).json(result.data);
  } catch (error) { console.error('getWorkflowEvents error:', error); return res.status(503).json({ error: 'Workflow engine is unavailable' }); }
};

export const cancelWorkflow = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId; if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (req.user?.role !== 'ADMIN') return res.status(403).json({ error: 'Admin role required to cancel workflows' });
    const workflow = await engineRequest(`/internal/workflows/${encodeURIComponent(req.params.id)}`);
    if (workflow.status !== 200) return res.status(workflow.status).json(workflow.data);
    if (!await ownsProject(String(workflow.data.projectId), userId)) return res.status(404).json({ error: 'Workflow not found' });
    const result = await engineRequest(`/internal/workflows/${encodeURIComponent(req.params.id)}/cancel`, 'POST', {});
    return res.status(result.status).json(result.data);
  } catch (error) { console.error('cancelWorkflow error:', error); return res.status(503).json({ error: 'Workflow engine is unavailable' }); }
};
