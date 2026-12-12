import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../server';
import prisma from '../db';
import { schedulerService } from '../services/scheduler';

let token = '';
let projectId = '';
let queueId = '';
const testEmail = `test-user-${Date.now()}@example.com`;
const testPassword = 'Password123!';

beforeAll(async () => {
  // Ensure scheduler daemon is stopped during unit testing to avoid background polling locking
  schedulerService.stop();
  // Clear any existing test users
  await prisma.user.deleteMany({
    where: { email: { startsWith: 'test-user-' } },
  });
});

afterAll(async () => {
  // Clean up
  await prisma.user.deleteMany({
    where: { email: { startsWith: 'test-user-' } },
  });
  await prisma.$disconnect();
});

describe('Distributed Job Scheduler APIs', () => {
  it('should register a new user successfully and create default project', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        email: testEmail,
        password: testPassword,
        name: 'Test Engineer',
      });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('token');
    expect(res.body.user).toHaveProperty('email', testEmail);
    token = res.body.token;
  });

  it('should authenticate user and return token on login', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({
        email: testEmail,
        password: testPassword,
      });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('token');
    expect(res.body.user).toHaveProperty('email', testEmail);
  });

  it('should fail authentication on invalid credentials', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({
        email: testEmail,
        password: 'WrongPassword!',
      });

    expect(res.status).toBe(401);
    expect(res.body).toHaveProperty('error');
  });

  it('should retrieve user projects including the default onboarding project', async () => {
    const res = await request(app)
      .get('/api/projects')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body[0]).toHaveProperty('name', 'Default Project');
    projectId = res.body[0].id;
  });

  it('should create a custom queue under the active project', async () => {
    const res = await request(app)
      .post('/api/queues')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'email-verification',
        priority: 3, // High priority
        concurrencyLimit: 10,
        projectId,
      });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('name', 'email-verification');
    expect(res.body).toHaveProperty('priority', 3);
    queueId = res.body.id;
  });

  it('should dispatch an IMMEDIATE job to the designated queue', async () => {
    const res = await request(app)
      .post('/api/jobs')
      .set('Authorization', `Bearer ${token}`)
      .send({
        queueId,
        type: 'IMMEDIATE',
        payload: { userId: '12345', template: 'welcome' },
      });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('status', 'QUEUED');
    expect(res.body).toHaveProperty('type', 'IMMEDIATE');
  });

  it('should prevent a VIEWER user from creating a custom queue (RBAC)', async () => {
    // Register a viewer user
    const viewerEmail = `test-viewer-${Date.now()}@example.com`;
    const regRes = await request(app)
      .post('/api/auth/register')
      .send({
        email: viewerEmail,
        password: testPassword,
        name: 'Viewer Engineer',
        role: 'VIEWER',
      });
    expect(regRes.status).toBe(201);
    const viewerToken = regRes.body.token;

    // Try creating a queue, should be forbidden
    const res = await request(app)
      .post('/api/queues')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        name: 'forbidden-queue',
        priority: 2,
        concurrencyLimit: 2,
        projectId,
      });

    expect(res.status).toBe(403);
    expect(res.body).toHaveProperty('error');
  });

  it('should support workflow dependencies by saving dependsOnJobId', async () => {
    // Create Job A
    const resA = await request(app)
      .post('/api/jobs')
      .set('Authorization', `Bearer ${token}`)
      .send({
        queueId,
        type: 'IMMEDIATE',
        payload: { task: 'JobA' },
      });
    expect(resA.status).toBe(201);
    const jobAId = resA.body.id;

    // Create Job B depending on Job A
    const resB = await request(app)
      .post('/api/jobs')
      .set('Authorization', `Bearer ${token}`)
      .send({
        queueId,
        type: 'IMMEDIATE',
        payload: { task: 'JobB' },
        dependsOnJobId: jobAId,
      });

    expect(resB.status).toBe(201);
    expect(resB.body).toHaveProperty('dependsOnJobId', jobAId);
  });
});
