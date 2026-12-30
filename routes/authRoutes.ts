import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { usersApi } from '../services/api.js';
import {
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
  isLegacyPasswordHash,
  isVerifiedSuperAdmin,
  getJwtSecret,
  generateToken,
} from '../utils/authHelpers.js';
import { User, SignupBody, LoginBody, AuthResponse, AuthErrorResponse, ApiResponse, JWTPayload } from '../types/index.js';
import {
  buildFacebookAuthOAuthUrl,
  exchangeCodeForUserAccessToken,
  getFacebookAuthRedirectUri,
  getFacebookUserProfile,
} from '../services/facebook.js';
import {
  validate,
  loginSchema,
  signupSchema,
  adminResetPasswordSchema,
} from '../utils/validation.js';
import { authMiddleware } from '../middleware/auth.js';
import {
  loginRateLimiter,
  signupRateLimiter,
  oauthRateLimiter,
  adminResetPasswordRateLimiter,
} from '../middleware/rateLimiter.js';
import { logJson, maskEmail } from '../utils/logger.js';

const router: Router = Router();

const AUTH_FB_STATE_AUDIENCE = 'scraft_auth_facebook';
const AUTH_FB_STATE_TTL = '10m';
const MAX_CONSUMED_JTIS = 5_000;
const consumedAuthStateJtis = new Map<string, number>();

const OAUTH_EXCHANGE_TTL_MS = 60 * 1000;
const MAX_OAUTH_EXCHANGE_CODES = 1_000;
const oauthExchangeCodes = new Map<string, { token: string; user: User; expiresAt: number }>();

function toMySqlDatetime(value?: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const d = value instanceof Date ? value : value ? new Date(String(value)) : new Date();
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().replace('T', ' ').slice(0, 19);
  }
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

function getCreatedAt(): string {
  return toMySqlDatetime(new Date());
}

function normalizeOrigin(input: string): string | null {
  const raw = String(input || '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function computeAppOriginFromApiOrigin(origin: string): string | null {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return null;
  try {
    const url = new URL(normalized);
    const hostname = String(url.hostname || '');
    if (!hostname.startsWith('api.')) return null;
    url.hostname = `app.${hostname.slice('api.'.length)}`;
    return url.origin;
  } catch {
    return null;
  }
}

function getTrustedBaseOrigin(): string {
  const candidates = [
    process.env.APP_BASE_URL,
    process.env.APP_URL,
    process.env.FRONTEND_URL,
    process.env.PUBLIC_BASE_URL,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeOrigin(String(candidate || ''));
    if (!normalized) continue;
    try {
      const url = new URL(normalized);
      if (url.hostname.startsWith('api.')) {
        const derived = computeAppOriginFromApiOrigin(normalized);
        if (derived) return derived;
      }
      return url.origin;
    } catch {
      continue;
    }
  }
  return process.env.NODE_ENV === 'production'
    ? 'https://app.breaktheice.in'
    : 'http://localhost:3000';
}

function getTrustedApiOrigin(): string {
  const candidates = [process.env.PUBLIC_BASE_URL, process.env.API_BASE_URL];
  for (const candidate of candidates) {
    const normalized = normalizeOrigin(String(candidate || ''));
    if (normalized) return normalized;
  }
  return `http://localhost:${Number(process.env.PORT) || 3006}`;
}

function resolveAllowedReturnToOrigins(): Set<string> {
  const allowed = new Set<string>();
  const envLists = [
    process.env.CORS_ALLOWED_ORIGINS,
    process.env.ALLOWED_ORIGINS,
  ];
  for (const rawList of envLists) {
    for (const item of String(rawList || '').split(',')) {
      const normalized = normalizeOrigin(item);
      if (normalized) allowed.add(normalized);
    }
  }

  for (const envKey of ['APP_BASE_URL', 'PUBLIC_BASE_URL', 'APP_URL', 'FRONTEND_URL'] as const) {
    const normalized = normalizeOrigin(String(process.env[envKey] || ''));
    if (!normalized) continue;
    allowed.add(normalized);
    const derivedApp = computeAppOriginFromApiOrigin(normalized);
    if (derivedApp) allowed.add(derivedApp);
  }

  allowed.add('https://breaktheice.in');
  allowed.add('https://www.breaktheice.in');
  allowed.add('https://app.breaktheice.in');

  if (process.env.NODE_ENV !== 'production') {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }

  return allowed;
}

function createAuthFacebookState(action: 'login' | 'signup', returnTo?: string): string {
  return jwt.sign(
    {
      action,
      ...(returnTo ? { returnTo } : {}),
    },
    getJwtSecret(),
    {
      algorithm: 'HS256',
      audience: AUTH_FB_STATE_AUDIENCE,
      expiresIn: AUTH_FB_STATE_TTL,
      jwtid: crypto.randomUUID(),
    }
  );
}

function consumeAuthFacebookState(state: string): { action: 'login' | 'signup'; returnTo?: string } {
  const decoded = jwt.verify(state, getJwtSecret(), {
    algorithms: ['HS256'],
    audience: AUTH_FB_STATE_AUDIENCE,
  }) as jwt.JwtPayload;

  const jti = String(decoded.jti || '').trim();
  const action = decoded.action === 'signup' ? 'signup' : decoded.action === 'login' ? 'login' : null;
  if (!jti || !action) {
    throw new Error('invalid_state');
  }

  const now = Date.now();
  for (const [key, expiresAt] of consumedAuthStateJtis) {
    if (expiresAt <= now) consumedAuthStateJtis.delete(key);
  }
  if (consumedAuthStateJtis.has(jti)) {
    throw new Error('state_replayed');
  }
  if (consumedAuthStateJtis.size >= MAX_CONSUMED_JTIS) {
    const oldest = consumedAuthStateJtis.keys().next().value;
    if (oldest !== undefined) consumedAuthStateJtis.delete(oldest);
  }
  const expMs = typeof decoded.exp === 'number' ? decoded.exp * 1000 : now + 10 * 60 * 1000;
  consumedAuthStateJtis.set(jti, expMs);

  const returnTo =
    typeof decoded.returnTo === 'string' && normalizeOrigin(decoded.returnTo)
      ? normalizeOrigin(decoded.returnTo) || undefined
      : undefined;

  return { action, ...(returnTo ? { returnTo } : {}) };
}

function storeOAuthExchangeCode(token: string, user: User): string {
  const now = Date.now();
  for (const [key, entry] of oauthExchangeCodes) {
    if (entry.expiresAt <= now) oauthExchangeCodes.delete(key);
  }
  while (oauthExchangeCodes.size >= MAX_OAUTH_EXCHANGE_CODES) {
    const oldest = oauthExchangeCodes.keys().next().value;
    if (oldest === undefined) break;
    oauthExchangeCodes.delete(oldest);
  }
  const code = crypto.randomBytes(32).toString('hex');
  oauthExchangeCodes.set(code, { token, user, expiresAt: now + OAUTH_EXCHANGE_TTL_MS });
  return code;
}

export const login = async (req: Request<{}, {}, LoginBody>, res: Response<AuthResponse | AuthErrorResponse>): Promise<void> => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      res.status(400).json({
        success: false,
        status: 'error',
        error: 'Email and password are required',
      });
      return;
    }

    const normalizedEmail: string = String(email).toLowerCase().trim();
    const rawPassword: string = String(password);
    const trimmedPassword: string = rawPassword.trim();

    const searchResponse = await usersApi.searchUserByEmail(normalizedEmail) as ApiResponse<User[]>;
    const foundUser: User | undefined =
      searchResponse.status === 'success' && Array.isArray(searchResponse.data)
        ? searchResponse.data[0]
        : undefined;

    if (!foundUser) {
      verifyDummyPassword();
      res.status(401).json({
        success: false,
        status: 'error',
        error: 'Invalid email or password',
      });
      return;
    }

    const storedPassword: string = String(foundUser.password || '').trim();
    if (!verifyPassword(rawPassword, storedPassword)) {
      res.status(401).json({
        success: false,
        status: 'error',
        error: 'Invalid email or password',
      });
      return;
    }

    // Transparently upgrade legacy SHA-256 hashes to salted scrypt on login.
    if (isLegacyPasswordHash(storedPassword)) {
      try {
        await usersApi.updateUser(foundUser.id, { password: hashPassword(trimmedPassword) });
      } catch (rehashError) {
        console.warn('[Auth] Failed to upgrade legacy password hash for user', foundUser.id, (rehashError as Error)?.message);
      }
    }

    const userForToken: JWTPayload = {
      id: foundUser.id,
      email: foundUser.email,
    };

    const user: User = {
      id: foundUser.id,
      name: foundUser.name,
      email: foundUser.email,
      created_at: foundUser.created_at || new Date().toISOString(),
      accepted_terms: foundUser.accepted_terms,
      accepted_terms_at: foundUser.accepted_terms_at,
    };

    const token: string = generateToken(userForToken);

    res.json({
      success: true,
      status: 'success',
      data: {
        user,
        token,
      },
    });
  } catch (error) {
    console.error('Error in POST /api/auth/login:', error);
    res.status(500).json({
      success: false,
      status: 'error',
      error: 'Login failed',
    });
  }
};

function isAcceptedTermsSchemaError(value: unknown): boolean {
  if (!value) return false;
  const parts: string[] = [];
  if (typeof value === 'string') {
    parts.push(value);
  } else if (typeof value === 'object') {
    const obj = value as Record<string, any>;
    for (const candidate of [
      obj.message,
      obj.error,
      obj.data?.message,
      obj.data?.error,
    ]) {
      if (typeof candidate === 'string') parts.push(candidate);
    }
  }
  const combined = parts.join(' ').toLowerCase();
  return (
    combined.includes('accepted_terms') ||
    combined.includes('unknown column') ||
    combined.includes('no such column')
  );
}

export const signup = async (req: Request<{}, {}, SignupBody>, res: Response<AuthResponse | AuthErrorResponse>): Promise<void> => {
  try {
    const { name, email, password, accepted_terms, accepted_terms_at } = req.body || {};

    if (!name || !email || !password) {
      res.status(400).json({
        success: false,
        status: 'error',
        error: 'Name, email, and password are required',
      });
      return;
    }

    const normalizedEmail: string = String(email).toLowerCase().trim();
    const trimmedPassword: string = String(password).trim();

    const existing = await usersApi.searchUserByEmail(normalizedEmail) as ApiResponse<User[]>;
    if (existing.status === 'success' && existing.data && existing.data.length > 0) {
      res.status(409).json({
        success: false,
        status: 'error',
        error: 'An account with this email already exists',
      });
      return;
    }

    const hashedPassword: string = hashPassword(trimmedPassword);
    const createdAt = getCreatedAt();
    const normalizedAcceptedTerms = Number(accepted_terms ? 1 : 0);
    const normalizedAcceptedTermsAt = accepted_terms_at ? toMySqlDatetime(String(accepted_terms_at)) : createdAt;

    let acceptedTermsPersisted = true;
    let createResponse: ApiResponse<User>;

    const retryWithoutAcceptedTerms = async (): Promise<ApiResponse<User>> => {
      acceptedTermsPersisted = false;
      console.warn('[Auth] Retrying user creation without accepted_terms columns due to schema mismatch');
      return (await usersApi.createUser({
        name,
        email: normalizedEmail,
        password: hashedPassword,
        created_at: createdAt,
      })) as ApiResponse<User>;
    };

    try {
      createResponse = (await usersApi.createUser({
        name,
        email: normalizedEmail,
        password: hashedPassword,
        created_at: createdAt,
        accepted_terms: normalizedAcceptedTerms,
        accepted_terms_at: normalizedAcceptedTermsAt,
      })) as ApiResponse<User>;
    } catch (createError: any) {
      if (isAcceptedTermsSchemaError(createError)) {
        createResponse = await retryWithoutAcceptedTerms();
      } else if (createError?.status === 409) {
        res.status(409).json({
          success: false,
          status: 'error',
          error: 'An account with this email already exists',
        });
        return;
      } else {
        throw createError;
      }
    }

    // Fallback if upstream returns a 2xx non-success body for missing accepted_terms columns.
    if (
      acceptedTermsPersisted &&
      createResponse.status !== 'success' &&
      isAcceptedTermsSchemaError(createResponse)
    ) {
      createResponse = await retryWithoutAcceptedTerms();
    }

    const createdUserId = (createResponse as any)?.id ?? (createResponse as any)?.data?.id;
    if (createResponse.status !== 'success' || !createdUserId) {
      res.status(500).json({
        success: false,
        status: 'error',
        error: createResponse.message || 'Failed to create user',
      });
      return;
    }

    const userForToken: JWTPayload = {
      id: Number(createdUserId),
      email: normalizedEmail,
    };

    const user: User = {
      id: Number(createdUserId),
      name,
      email: normalizedEmail,
      created_at: createdAt,
      ...(acceptedTermsPersisted
        ? {
            accepted_terms: normalizedAcceptedTerms,
            accepted_terms_at: normalizedAcceptedTermsAt,
          }
        : {}),
    };

    const token: string = generateToken(userForToken);

    res.status(201).json({
      success: true,
      status: 'success',
      data: {
        user,
        token,
        accepted_terms_persisted: acceptedTermsPersisted,
      },
    });
  } catch (error) {
    console.error('Error in POST /api/users:', error);
    res.status(500).json({
      success: false,
      status: 'error',
      error: 'Failed to create user',
    });
  }
};

/**
 * Start Facebook OAuth flow for user authentication (login or signup).
 * Route: GET /api/auth/facebook/start
 */
router.get('/auth/facebook/start', oauthRateLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const { action } = req.query as { action?: string };

    if (!action || (action !== 'login' && action !== 'signup')) {
      res.status(400).json({
        success: false,
        status: 'error',
        error: 'Action parameter is required and must be "login" or "signup"',
      });
      return;
    }

    const redirectUri = getFacebookAuthRedirectUri(getTrustedApiOrigin());
    const returnToRaw = String((req.query as any)?.return_to || (req.query as any)?.returnTo || '').trim();
    const returnToOrigin = normalizeOrigin(returnToRaw);
    const allowedReturnTo = resolveAllowedReturnToOrigins();
    const safeReturnTo = returnToOrigin && allowedReturnTo.has(returnToOrigin) ? returnToOrigin : undefined;
    const state = createAuthFacebookState(action as 'login' | 'signup', safeReturnTo);
    const authUrl = buildFacebookAuthOAuthUrl(redirectUri, state);

    res.json({
      status: 'success',
      data: {
        authUrl,
      },
    });
  } catch (error) {
    console.error('Error in GET /api/auth/facebook/start:', error);
    res.status(500).json({
      success: false,
      status: 'error',
      error: 'Failed to start Facebook OAuth flow',
    });
  }
});

/**
 * Facebook OAuth callback handler for user authentication.
 * Route: GET /api/auth/facebook/callback
 */
router.get('/auth/facebook/callback', oauthRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const allowedOrigins = resolveAllowedReturnToOrigins();
  let appRedirectBase = getTrustedBaseOrigin().replace(/\/+$/, '');

  try {
    const { code, state, error: fbError, error_description } = req.query as {
      code?: string;
      state?: string;
      error?: string;
      error_description?: string;
    };

    if (!code || !state) {
      res.redirect(`${appRedirectBase}/login?error=${encodeURIComponent('missing_code_or_state')}`);
      return;
    }

    const decodedState = consumeAuthFacebookState(String(state));
    if (decodedState.returnTo && allowedOrigins.has(decodedState.returnTo)) {
      appRedirectBase = decodedState.returnTo.replace(/\/+$/, '');
    }

    if (fbError) {
      console.error('Facebook OAuth error:', fbError, error_description);
      res.redirect(`${appRedirectBase}/login?error=${encodeURIComponent(String(fbError))}`);
      return;
    }

    const { action } = decodedState;
    const redirectUri = getFacebookAuthRedirectUri(getTrustedApiOrigin());

    const token = await exchangeCodeForUserAccessToken(String(code), redirectUri);
    const fbProfile = await getFacebookUserProfile(token.access_token);

    if (!fbProfile.email) {
      res.redirect(`${appRedirectBase}/login?error=${encodeURIComponent('email_required')}`);
      return;
    }

    const normalizedEmail = fbProfile.email.toLowerCase().trim();
    const existingUserResponse = await usersApi.searchUserByEmail(normalizedEmail) as ApiResponse<User[]>;
    const existingUser =
      existingUserResponse.status === 'success' && existingUserResponse.data && existingUserResponse.data.length > 0
        ? existingUserResponse.data[0]
        : null;

    if (action === 'login') {
      if (!existingUser) {
        res.redirect(`${appRedirectBase}/login?error=${encodeURIComponent('no_account_found')}`);
        return;
      }

      const user: User = {
        id: existingUser.id,
        name: existingUser.name,
        email: existingUser.email,
        created_at: existingUser.created_at || new Date().toISOString(),
        accepted_terms: existingUser.accepted_terms,
        accepted_terms_at: existingUser.accepted_terms_at,
      };
      const jwtToken = generateToken({ id: existingUser.id, email: existingUser.email });
      const exchangeCode = storeOAuthExchangeCode(jwtToken, user);
      res.redirect(`${appRedirectBase}/login#oauth_code=${encodeURIComponent(exchangeCode)}`);
      return;
    }

    // Signup flow: never auto-merge / auto-login an existing email/password account.
    if (existingUser) {
      res.redirect(`${appRedirectBase}/login?error=${encodeURIComponent('account_exists_use_password')}`);
      return;
    }

    const randomPassword = crypto.randomBytes(32).toString('hex');
    const hashedPassword = hashPassword(randomPassword);
    const createdAt = getCreatedAt();

    const createResponse = await usersApi.createUser({
      name: fbProfile.name || normalizedEmail.split('@')[0],
      email: normalizedEmail,
      password: hashedPassword,
      created_at: createdAt,
    });

    const createdUserId = (createResponse as any)?.id ?? (createResponse as any)?.data?.id;
    if (createResponse.status !== 'success' || !createdUserId) {
      res.redirect(`${appRedirectBase}/signup?error=${encodeURIComponent('failed_to_create_account')}`);
      return;
    }

    const user: User = {
      id: Number(createdUserId),
      name: fbProfile.name ?? normalizedEmail.split('@')[0] ?? 'User',
      email: normalizedEmail,
      created_at: createdAt,
      accepted_terms: 0,
      accepted_terms_at: '',
    };
    const jwtToken = generateToken({ id: Number(createdUserId), email: normalizedEmail });
    const exchangeCode = storeOAuthExchangeCode(jwtToken, user);
    res.redirect(`${appRedirectBase}/login#oauth_code=${encodeURIComponent(exchangeCode)}`);
  } catch (error: any) {
    console.error('Error in GET /api/auth/facebook/callback:', error);
    const rawMessage = String(error?.message || '');
    const safeErrorCode =
      rawMessage === 'invalid_state' || rawMessage === 'state_replayed'
        ? rawMessage
        : 'oauth_failed';
    res.redirect(`${appRedirectBase}/login?error=${encodeURIComponent(safeErrorCode)}`);
  }
});

/**
 * Exchange single-use OAuth code for JWT session (avoids exposing JWT in URLs).
 * Route: POST /api/auth/oauth/exchange
 */
router.post('/auth/oauth/exchange', oauthRateLimiter, (req: Request, res: Response<AuthResponse | AuthErrorResponse>): void => {
  const code = String((req.body as any)?.code || '').trim();
  if (!code) {
    res.status(400).json({
      success: false,
      status: 'error',
      error: 'OAuth exchange code is required',
    });
    return;
  }

  const entry = oauthExchangeCodes.get(code);
  oauthExchangeCodes.delete(code);

  if (!entry || entry.expiresAt <= Date.now()) {
    res.status(401).json({
      success: false,
      status: 'error',
      error: 'Invalid or expired OAuth code',
    });
    return;
  }

  res.json({
    success: true,
    status: 'success',
    data: {
      user: entry.user,
      token: entry.token,
    },
  });
});

router.post('/users', signupRateLimiter, validate(signupSchema), signup);
router.post('/auth/login', loginRateLimiter, validate(loginSchema), login);

// ============ ADMIN: RESET USER PASSWORD ============
router.post(
  '/auth/admin/reset-password',
  authMiddleware,
  adminResetPasswordRateLimiter,
  validate(adminResetPasswordSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const adminUser = (req as any).user as JWTPayload;
      if (!(await isVerifiedSuperAdmin(adminUser?.id))) {
        res.status(403).json({ status: 'error', message: 'Only the super admin can reset passwords' });
        return;
      }

      const { user_id, new_password } = req.body as { user_id: number; new_password: string };
      const targetUserId = Number(user_id);

      const targetUser = await usersApi.getUserById(targetUserId) as ApiResponse<User>;
      const targetRecord = Array.isArray(targetUser.data) ? targetUser.data[0] : targetUser.data;
      if (targetUser.status !== 'success' || !targetRecord) {
        res.status(404).json({ status: 'error', message: 'User not found' });
        return;
      }

      const hashedPassword = hashPassword(String(new_password));
      const updateResponse = await usersApi.updateUser(targetUserId, { password: hashedPassword });

      if ((updateResponse as any).status !== 'success') {
        res.status(500).json({ status: 'error', message: 'Failed to reset password' });
        return;
      }

      logJson('warn', 'super_admin_password_reset', {
        actorUserId: adminUser.id,
        targetUserId,
        targetEmail: maskEmail(targetRecord.email),
      });

      res.json({
        status: 'success',
        message: `Password reset successfully for ${targetRecord.email}`,
      });
    } catch (error) {
      console.error('Error in POST /api/auth/admin/reset-password:', error);
      res.status(500).json({ status: 'error', message: 'Failed to reset password' });
    }
  }
);

export default router;
