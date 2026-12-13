import os from 'os';
import crypto from 'crypto';
import prisma from './db';

const WORKER_NAME = process.argv.find(arg => arg.startsWith('--name='))?.split('=')[1] || `Worker-${crypto.randomBytes(3).toString('hex')}`;
const CONCURRENCY = parseInt(process.argv.find(arg => arg.startsWith('--concurrency='))?.split('=')[1] || '5');
const TARGET_QUEUE = process.argv.find(arg => arg.startsWith('--queue='))?.split('=')[1] || null;
const LEASE_MS = 15_000;
const workerId = crypto.randomUUID();

let runningJobs = 0;
let isShuttingDown = false;
let pollTimer: NodeJS.Timeout | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;

// Helper: Sleep function
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Helper: Trigger webhook event notification
const triggerWebhook = async (webhookUrl: string, jobInfo: any) => {
  try {
    console.log(`[Webhook] Triggering webhook event notification to ${webhookUrl}...`);
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'job.execution.finished',
        timestamp: new Date().toISOString(),
        data: jobInfo
      })
    });
    console.log(`[Webhook] Webhook response status: ${response.status}`);
  } catch (err: any) {
    console.error(`[Webhook] Webhook notification failed: ${err.message}`);
  }
};

// Helper: Calculate backoff delay
const calculateBackoff = (attempt: number, policy: any) => {
  const baseDelay = policy?.delaySeconds ?? 5;
  const strategy = policy?.strategy ?? 'FIXED';

  if (strategy === 'LINEAR') {
    return baseDelay * attempt;
  }
  if (strategy === 'EXPONENTIAL') {
    return baseDelay * Math.pow(2, attempt - 1);
  }
  return baseDelay; // FIXED
};

// Helper: AI diagnostic summary parser
const generateFailureSummary = (errorMsg: string, job: any): string => {
  const time = new Date().toLocaleString();
  let cause = "Unknown runtime error occurred.";
  let impact = "High - Job processing halted.";
  let steps = ["Check worker console output for structural crashes."];

  const lowerMsg = errorMsg.toLowerCase();
  
  if (lowerMsg.includes("timeout") || lowerMsg.includes("etimedout")) {
    cause = "Socket or read connection timeout. The downstream host is taking too long to respond.";
    impact = "Medium - Network blockage detected.";
    steps = [
      "Check connection metrics on the downstream service.",
      "Increase the client timeout thresholds in your payload configuration.",
      "Check if any rate limiting policies are active on the target endpoint."
    ];
  } else if (lowerMsg.includes("connrefused") || lowerMsg.includes("connect")) {
    cause = "Connection refused by target host. Either the host is offline, or the network port is closed.";
    impact = "Critical - Service offline.";
    steps = [
      "Verify the target URL/host address is correct.",
      "Ensure the downstream microservice is running and listening on the designated port.",
      "Check local network configurations and firewall access control rules."
    ];
  } else if (lowerMsg.includes("simulated")) {
    cause = "User-directed simulation failure. The job payload explicitly requested this execution to fail.";
    impact = "Low - Testing scenario.";
    steps = [
      "Review the payload parameters in Job Explorer.",
      "Set the 'fail' property to false inside the payload JSON to allow success."
    ];
  } else if (lowerMsg.includes("unauthorized") || lowerMsg.includes("401") || lowerMsg.includes("403")) {
    cause = "Authentication or authorization block. The credentials used are invalid or expired.";
    impact = "Critical - Security/access lock.";
    steps = [
      "Verify API credentials and headers in the job payload.",
      "Regenerate client secrets or auth tokens and queue a manual retry."
    ];
  } else if (lowerMsg.includes("not found") || lowerMsg.includes("404")) {
    cause = "Resource not found. The target file, API route, or database record could not be located.";
    impact = "Medium - Invalid resource target.";
    steps = [
      "Check the target path or request URL for spelling mistakes.",
      "Ensure the resource has not been archived or deleted from the downstream target."
    ];
  }

  return `### 🤖 AI Diagnostic Summary
*Generated on ${time}*

**Root Cause Analysis:**
${cause}

**System Impact:**
${impact}

**Recommended Action Steps:**
${steps.map((s, idx) => `${idx + 1}. ${s}`).join('\n')}
`;
};

// Register worker
const registerWorker = async () => {
  try {
    await prisma.worker.create({
      data: {
        id: workerId,
        name: WORKER_NAME,
        status: 'ACTIVE',
        hostname: os.hostname(),
        concurrency: CONCURRENCY,
        runningJobsCount: 0,
      },
    });
    console.log(`[Worker] Registered "${WORKER_NAME}" (ID: ${workerId}) with concurrency limit ${CONCURRENCY}`);
  } catch (error) {
    console.error('[Worker] Registration failed:', error);
    process.exit(1);
  }
};

// Send heartbeat
const sendHeartbeat = async () => {
  if (isShuttingDown) return;
  try {
    const memoryUsage = process.memoryUsage().heapUsed / 1024 / 1024; // MB
    const totalMemory = os.totalmem() / 1024 / 1024; // MB
    const memoryPercent = (memoryUsage / totalMemory) * 100;
    
    // Simple load average estimation
    const cpuPercent = os.loadavg()[0] * 10; // estimate

    await prisma.worker.update({
      where: { id: workerId },
      data: {
        lastHeartbeatAt: new Date(),
        status: 'ACTIVE',
        runningJobsCount: runningJobs,
      },
    });

    await prisma.workerHeartbeat.create({
      data: {
        workerId,
        cpuUsage: Math.min(cpuPercent, 100),
        memoryUsage: Math.min(memoryPercent, 100),
        activeJobs: runningJobs,
      },
    });
  } catch (error) {
    console.error('[Worker] Heartbeat failed:', error);
  }
};

// Poll and claim job
const pollAndClaim = async () => {
  if (isShuttingDown) return;
  if (runningJobs >= CONCURRENCY) return;

  try {
    const claimToken = crypto.randomBytes(16).toString('hex');

    // Atomic claim via transaction rollback on concurrency checks
    const claimedJob = await prisma.$transaction(async (tx) => {
      // Find the next available job matching active queues
      const job = await tx.job.findFirst({
        where: {
          status: 'QUEUED',
          queue: { 
            status: 'ACTIVE',
            ...(TARGET_QUEUE ? { name: TARGET_QUEUE } : {})
          },
          OR: [
            { dependsOnJobId: null },
            { dependsOn: { status: 'COMPLETED' } }
          ]
        },
        orderBy: [
          { queue: { priority: 'desc' } }, // priority: 3 -> 2 -> 1
          { createdAt: 'asc' },            // FIFO
        ],
        include: {
          queue: {
            include: { retryPolicy: true },
          },
        },
      });

      if (!job) return null;

      // Update claim atomically
      const updated = await tx.job.updateMany({
        where: {
          id: job.id,
          status: 'QUEUED',
        },
        data: {
          status: 'CLAIMED',
          claimedByWorkerId: workerId,
          claimToken,
          leaseUntil: new Date(Date.now() + LEASE_MS),
        },
      });

      if (updated.count === 0) {
        throw new Error('Job locked by another worker');
      }

      return job;
    }).catch(() => null);

    if (claimedJob) {
      // Execute job in background
      runningJobs++;
      executeJob(claimedJob, claimToken).catch(err => {
        console.error(`[Worker] Error running job ${claimedJob.id}:`, err);
      });
    }
  } catch (error) {
    console.error('[Worker] Polling error:', error);
  }
};

// Execute job task
const executeJob = async (job: any, claimToken: string) => {
  const startedAt = new Date();
  console.log(`[Worker] Claimed Job ${job.id} on queue "${job.queue.name}"`);
  let finalStatus = 'COMPLETED';
  let executionError: string | null = null;

  // Move job to RUNNING
  const started = await prisma.job.updateMany({
    where: { id: job.id, status: 'CLAIMED', claimedByWorkerId: workerId, claimToken },
    data: { status: 'RUNNING', leaseUntil: new Date(Date.now() + LEASE_MS) },
  });
  if (!started.count) {
    runningJobs--;
    return;
  }

  const leaseTimer = setInterval(() => {
    prisma.job.updateMany({
      where: { id: job.id, status: 'RUNNING', claimedByWorkerId: workerId, claimToken },
      data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
    }).catch(error => console.error(`[Worker] Lease renewal failed for ${job.id}:`, error));
  }, 5_000);

  await prisma.jobLog.create({
    data: {
      jobId: job.id,
      level: 'INFO',
      message: `Worker "${WORKER_NAME}" started executing the job.`,
    },
  });

  let parsedPayload: any = {};
  try {
    parsedPayload = JSON.parse(job.payload);
  } catch {
    parsedPayload = { raw: job.payload };
  }

  // Parse parameters from payload
  const durationMs = parsedPayload.duration ?? Math.floor(Math.random() * 2000) + 1000;
  const shouldFail = parsedPayload.fail === true;

  try {
    const taskType = parsedPayload.taskType;

    if (taskType === 'http_fetch') {
      const url = parsedPayload.url || 'https://jsonplaceholder.typicode.com/todos/1';
      await prisma.jobLog.create({
        data: {
          jobId: job.id,
          level: 'INFO',
          message: `Executing real HTTP request. Fetching data from: ${url}`,
        },
      });

      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP Fetch failed with status code: ${response.status}`);
      }
      const data = await response.json();
      const preview = JSON.stringify(data).substring(0, 200);

      await prisma.jobLog.create({
        data: {
          jobId: job.id,
          level: 'INFO',
          message: `HTTP Fetch completed successfully! Payload response preview: ${preview}`,
        },
      });
    } 
    else if (taskType === 'fibonacci') {
      const n = parseInt(parsedPayload.number ?? '30');
      await prisma.jobLog.create({
        data: {
          jobId: job.id,
          level: 'INFO',
          message: `Executing CPU intensive task: Calculating Fibonacci number of ${n}...`,
        },
      });

      const fib = (x: number): number => (x <= 1 ? x : fib(x - 1) + fib(x - 2));
      const result = fib(n);

      await prisma.jobLog.create({
        data: {
          jobId: job.id,
          level: 'INFO',
          message: `CPU task completed successfully! Fibonacci(${n}) is ${result}`,
        },
      });
    } 
    else if (taskType === 'write_file') {
      const filename = parsedPayload.filename || `job_output_${job.id.substring(0, 8)}.txt`;
      const fileContent = parsedPayload.content || `Job execution timestamp: ${new Date().toISOString()}`;
      const fs = require('fs/promises');
      const path = require('path');
      
      await prisma.jobLog.create({
        data: {
          jobId: job.id,
          level: 'INFO',
          message: `Executing file creation task. Writing content to: ${filename}`,
        },
      });

      const outputDir = path.join(__dirname, '..', '..', 'scratch');
      await fs.mkdir(outputDir, { recursive: true });
      await fs.writeFile(path.join(outputDir, filename), fileContent, 'utf-8');

      await prisma.jobLog.create({
        data: {
          jobId: job.id,
          level: 'INFO',
          message: `Successfully wrote file output to projects/scratch/${filename}`,
        },
      });
    } 
    else {
      // Simulate processing
      let stepCount = Math.ceil(durationMs / 1000);
      for (let step = 1; step <= stepCount; step++) {
        if (isShuttingDown) throw new Error('Worker is shutting down');
        await sleep(Math.min(1000, durationMs - (step - 1) * 1000));
        await prisma.jobLog.create({
          data: {
            jobId: job.id,
            level: 'INFO',
            message: `Job processing progression: Step ${step}/${stepCount}...`,
          },
        });
      }

      if (shouldFail) {
        throw new Error(parsedPayload.errorMessage ?? 'Simulated execution failure');
      }
    }

    // Success transition
    const endedAt = new Date();
    const duration = endedAt.getTime() - startedAt.getTime();

    const completed = await prisma.job.updateMany({
      where: { id: job.id, status: 'RUNNING', claimedByWorkerId: workerId, claimToken },
      data: { status: 'COMPLETED', leaseUntil: null, claimedByWorkerId: null, claimToken: null },
    });
    if (!completed.count) return;

    await prisma.jobExecution.create({
      data: {
        jobId: job.id,
        workerId,
        status: 'SUCCESS',
        durationMs: duration,
        startedAt,
        endedAt,
        attemptNumber: job.retryCount + 1,
      },
    });

    await prisma.jobLog.create({
      data: {
        jobId: job.id,
        level: 'INFO',
        message: `Job execution finished successfully in ${duration}ms.`,
      },
    });

    // Check if batch job: update batch progress
    if (job.batchId) {
      await updateBatchProgress(job.batchId, 'SUCCESS');
    }

    console.log(`[Worker] Job ${job.id} completed successfully.`);
  } catch (error: any) {
    // Failure transition
    finalStatus = 'FAILED';
    executionError = error.message || 'Unknown error occurred';
    const endedAt = new Date();
    const duration = endedAt.getTime() - startedAt.getTime();
    const errorMsg = error.message || 'Unknown error occurred';

    await prisma.jobLog.create({
      data: {
        jobId: job.id,
        level: 'ERROR',
        message: `Execution failed: ${errorMsg}`,
      },
    });

    await prisma.jobExecution.create({
      data: {
        jobId: job.id,
        workerId,
        status: 'FAILED',
        error: errorMsg,
        durationMs: duration,
        startedAt,
        endedAt,
        attemptNumber: job.retryCount + 1,
      },
    });

    const nextAttempt = job.retryCount + 1;
    const maxRetries = job.maxRetries;

    if (nextAttempt <= maxRetries && !isShuttingDown) {
      const delaySec = calculateBackoff(nextAttempt, job.queue.retryPolicy);
      const runAt = new Date(Date.now() + delaySec * 1000);

      const rescheduled = await prisma.job.updateMany({
        where: { id: job.id, status: 'RUNNING', claimedByWorkerId: workerId, claimToken },
        data: {
          status: 'SCHEDULED',
          retryCount: nextAttempt,
          runAt,
          claimedByWorkerId: null,
          claimToken: null,
          leaseUntil: null,
        },
      });
      if (!rescheduled.count) return;

      await prisma.jobLog.create({
        data: {
          jobId: job.id,
          level: 'WARN',
          message: `Attempt ${nextAttempt} failed. Job rescheduled for retry at ${runAt.toISOString()} (Delay: ${delaySec}s).`,
        },
      });
      console.warn(`[Worker] Job ${job.id} failed. Rescheduling for retry in ${delaySec}s.`);
    } else {
      // Permanent failure
      const failureSummary = generateFailureSummary(errorMsg, job);
      const failed = await prisma.job.updateMany({
        where: { id: job.id, status: 'RUNNING', claimedByWorkerId: workerId, claimToken },
        data: { 
          status: 'FAILED',
          failureSummary,
          leaseUntil: null,
          claimedByWorkerId: null,
          claimToken: null,
        },
      });
      if (!failed.count) return;

      await prisma.jobLog.create({
        data: {
          jobId: job.id,
          level: 'ERROR',
          message: `Max retries (${maxRetries}) reached. Job permanently marked as FAILED (Dead Letter Queue).`,
        },
      });
      console.error(`[Worker] Job ${job.id} failed permanently (Max retries reached).`);

      if (job.batchId) {
        await updateBatchProgress(job.batchId, 'FAILED');
      }
    }
  } finally {
    clearInterval(leaseTimer);
    runningJobs--;
    await sendHeartbeat();

    if (parsedPayload.webhookUrl) {
      triggerWebhook(parsedPayload.webhookUrl, {
        jobId: job.id,
        queue: job.queue.name,
        status: finalStatus,
        error: executionError,
        durationMs: new Date().getTime() - startedAt.getTime()
      }).catch(() => {});
    }
  }
};

// Update batch statistics
const updateBatchProgress = async (batchId: string, result: 'SUCCESS' | 'FAILED') => {
  try {
    const batch = await prisma.batch.findUnique({ where: { id: batchId } });
    if (!batch) return;

    const completedIncrement = result === 'SUCCESS' ? 1 : 0;
    const failedIncrement = result === 'FAILED' ? 1 : 0;

    const updatedBatch = await prisma.batch.update({
      where: { id: batchId },
      data: {
        completedJobs: { increment: completedIncrement },
        failedJobs: { increment: failedIncrement },
      },
    });

    const processedJobs = updatedBatch.completedJobs + updatedBatch.failedJobs;
    if (processedJobs >= updatedBatch.totalJobs) {
      const finalStatus = updatedBatch.failedJobs > 0 ? 'FAILED' : 'COMPLETED';
      await prisma.batch.update({
        where: { id: batchId },
        data: { status: finalStatus },
      });
      console.log(`[Worker] Batch ${batchId} completed with status: ${finalStatus}`);
    }
  } catch (error) {
    console.error('[Worker] Failed to update batch progress:', error);
  }
};

// Graceful Shutdown
const handleShutdown = async (signal: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[Worker] Received ${signal}. Starting graceful shutdown...`);

  // Stop polling
  if (pollTimer) clearInterval(pollTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);

  // Set status to INACTIVE
  try {
    await prisma.worker.update({
      where: { id: workerId },
      data: { status: 'INACTIVE', runningJobsCount: 0 },
    });
    console.log('[Worker] Worker set to INACTIVE in DB');
  } catch (err) {
    console.error('[Worker] Failed to set worker INACTIVE:', err);
  }

  // Wait for running jobs to finish (up to 10s)
  let waitAttempts = 0;
  while (runningJobs > 0 && waitAttempts < 20) {
    console.log(`[Worker] Waiting for ${runningJobs} active jobs to complete (attempt ${waitAttempts + 1}/20)...`);
    await sleep(500);
    waitAttempts++;
  }

  console.log('[Worker] Graceful shutdown complete. Exiting.');
  process.exit(0);
};

// Boot worker
const main = async () => {
  await registerWorker();
  await sendHeartbeat();

  // Send heartbeats every 5 seconds
  heartbeatTimer = setInterval(sendHeartbeat, 5000);

  // Poll for jobs every 1 second
  pollTimer = setInterval(pollAndClaim, 1000);

  // Register signal listeners
  process.on('SIGINT', () => handleShutdown('SIGINT'));
  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
};

main().catch(err => {
  console.error('[Worker] Startup error:', err);
  process.exit(1);
});
