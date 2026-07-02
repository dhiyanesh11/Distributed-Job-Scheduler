import { Request, Response, NextFunction } from 'express';

const ipHits = new Map<string, { count: number; resetAt: number }>();

export const rateLimiter = (req: Request, res: Response, next: NextFunction) => {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const windowMs = 60 * 1000; // 1 minute window
  const maxHits = 30; // Max 30 requests per minute

  let record = ipHits.get(ip);
  if (!record || now > record.resetAt) {
    record = { count: 1, resetAt: now + windowMs };
    ipHits.set(ip, record);
  } else {
    record.count++;
  }

  // Set standard rate limit headers
  res.setHeader('X-RateLimit-Limit', maxHits);
  res.setHeader('X-RateLimit-Remaining', Math.max(0, maxHits - record.count));
  res.setHeader('X-RateLimit-Reset', Math.ceil((record.resetAt - now) / 1000));

  if (record.count > maxHits) {
    return res.status(429).json({ error: 'Too many requests. Rate limit exceeded. Try again in a minute.' });
  }

  next();
};
