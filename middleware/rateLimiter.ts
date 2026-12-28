import { Request, Response, NextFunction } from 'express';

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  keyGenerator?: (req: Request) => string;
  message?: string;
  maxKeys?: number;
}

const DEFAULT_MAX_KEYS = 10_000;

export function getClientIp(req: Request): string {
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
  return ip || 'unknown';
}

function pruneAndRecord(
  buckets: Map<string, number[]>,
  key: string,
  now: number,
  windowMs: number,
  max: number,
  maxKeys: number
): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const cutoff = now - windowMs;
  let timestamps = buckets.get(key);

  if (timestamps) {
    timestamps = timestamps.filter((ts) => ts > cutoff);
    if (timestamps.length === 0) {
      buckets.delete(key);
    } else {
      buckets.set(key, timestamps);
    }
  }

  if (!timestamps) {
    if (buckets.size >= maxKeys) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) {
        buckets.delete(oldestKey);
      }
    }
    timestamps = [];
  }

  if (timestamps.length >= max) {
    const oldestInWindow = timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldestInWindow + windowMs - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  timestamps.push(now);
  // Refresh insertion order for basic LRU-like eviction when hitting maxKeys
  buckets.delete(key);
  buckets.set(key, timestamps);

  return {
    allowed: true,
    remaining: Math.max(0, max - timestamps.length),
    retryAfterSeconds: 0,
  };
}

export function createRateLimiter(options: RateLimiterOptions) {
  const {
    windowMs,
    max,
    keyGenerator = (req) => getClientIp(req),
    message = 'Too many requests. Please try again later.',
    maxKeys = DEFAULT_MAX_KEYS,
  } = options;

  const buckets = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = keyGenerator(req) || getClientIp(req);
    const result = pruneAndRecord(buckets, key, Date.now(), windowMs, max, maxKeys);

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({
        success: false,
        status: 'error',
        error: message,
        message,
      });
      return;
    }

    next();
  };
}

const loginPerEmailIpLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => {
    const email = String((req.body as any)?.email || '').trim().toLowerCase();
    return `login:${getClientIp(req)}:${email || 'unknown'}`;
  },
  message: 'Too many login attempts. Please try again in a few minutes.',
});

const loginPerIpLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => `login_ip:${getClientIp(req)}`,
  message: 'Too many login attempts from this network. Please try again later.',
});

export const loginRateLimiter = (req: Request, res: Response, next: NextFunction): void => {
  loginPerIpLimiter(req, res, () => {
    loginPerEmailIpLimiter(req, res, next);
  });
};

export const signupRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => `signup:${getClientIp(req)}`,
  message: 'Too many signup attempts. Please try again later.',
});

export const oauthRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => `oauth:${getClientIp(req)}`,
  message: 'Too many authentication requests. Please try again later.',
});

export const adminResetPasswordRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => {
    const userId = Number((req as any).user?.id || 0);
    return `admin_reset:${userId > 0 ? `u${userId}` : getClientIp(req)}`;
  },
  message: 'Too many password reset requests. Please try again later.',
});

export const invitePublicRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => `invite:${getClientIp(req)}`,
  message: 'Too many invitation requests. Please try again later.',
});

export const emailVerifyRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: (req) => {
    const userId = Number((req as any).user?.id || 0);
    return `email_verify:${userId > 0 ? `u${userId}` : getClientIp(req)}`;
  },
  message: 'Too many email verification requests. Please wait a minute and try again.',
});

export const aiChatRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: (req) => {
    const userId = Number((req as any).user?.id || 0);
    return `ai_chat:${userId > 0 ? `u${userId}` : getClientIp(req)}`;
  },
  message: 'Too many AI chat requests. Please wait a moment and try again.',
});

export const smtpTestRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => {
    const wsId = String((req.params as any)?.workspaceId || 'ws');
    const userId = Number((req as any).user?.id || 0);
    return `smtp_test:${wsId}:${userId > 0 ? `u${userId}` : getClientIp(req)}`;
  },
  message: 'Too many SMTP test requests. Please try again later.',
});
