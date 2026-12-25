import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { ApiResponse, JWTPayload, User } from '../types/index.js';
import { usersApi } from '../services/api.js';

const SCRYPT_PREFIX = 'scrypt$';
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const;
const DUMMY_SALT = '00000000000000000000000000000000';
const DEFAULT_SUPER_ADMIN_EMAILS = ['scraftstudio@gmail.com'];
const HEX_PATTERN = /^[0-9a-f]+$/i;

function sha256Equals(raw: string, hexTarget: string): boolean {
  const digest = createHash('sha256').update(raw).digest('hex');
  const supplied = Buffer.from(digest, 'utf8');
  const stored = Buffer.from(hexTarget.toLowerCase(), 'utf8');
  return supplied.length === stored.length && timingSafeEqual(supplied, stored);
}

export const hashPassword = (password: string): string => {
  const normalized = String(password).trim();
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(normalized, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS).toString('hex');
  return `${SCRYPT_PREFIX}${salt}$${derived}`;
};

export const isLegacyPasswordHash = (hashedPassword: string): boolean => {
  const stored = String(hashedPassword || '').trim();
  return Boolean(stored && !stored.startsWith(SCRYPT_PREFIX));
};

export const verifyDummyPassword = (): void => {
  scryptSync('invalid-password-dummy-check', DUMMY_SALT, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
};

export const verifyPassword = (plainTextPassword: string, hashedPassword: string): boolean => {
  if (!hashedPassword) return false;
  const stored = String(hashedPassword).trim();
  const rawInput = String(plainTextPassword ?? '');
  const trimmedInput = rawInput.trim();

  if (stored.startsWith(SCRYPT_PREFIX)) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const salt = parts[1] || '';
    const keyHex = parts[2] || '';
    if (!salt || !keyHex || keyHex.length % 2 !== 0 || !HEX_PATTERN.test(keyHex)) {
      return false;
    }
    const expected = Buffer.from(keyHex, 'hex');
    const derived = scryptSync(trimmedInput, salt, expected.length, SCRYPT_OPTIONS);
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  }

  // Legacy unsalted SHA-256 compatibility for zero-downtime migration (rehashed on login).
  if (sha256Equals(trimmedInput, stored)) {
    return true;
  }
  if (rawInput !== trimmedInput && sha256Equals(rawInput, stored)) {
    return true;
  }
  return false;
};

export const getSuperAdminEmails = (): Set<string> => {
  const configured = String(process.env.SUPER_ADMIN_EMAILS || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  return new Set(configured.length > 0 ? configured : DEFAULT_SUPER_ADMIN_EMAILS);
};

export const isSuperAdminEmail = (email?: string | null): boolean => {
  const normalized = String(email || '').trim().toLowerCase();
  return Boolean(normalized && getSuperAdminEmails().has(normalized));
};

export const isVerifiedSuperAdmin = async (userId: number | undefined): Promise<boolean> => {
  const parsedId = Number(userId || 0);
  if (!Number.isSafeInteger(parsedId) || parsedId <= 0) return false;
  try {
    const res = (await usersApi.getUserById(parsedId)) as ApiResponse<User>;
    if (res.status !== 'success' || !res.data) return false;
    const dbUser = Array.isArray(res.data) ? res.data[0] : res.data;
    return isSuperAdminEmail(dbUser?.email);
  } catch {
    return false;
  }
};

export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET?.trim();
  if (secret) return secret;
  throw new Error('JWT_SECRET is required');
};

export const generateEventId = (): string => {
  return `evt_${Date.now()}_${randomBytes(6).toString('hex')}`;
};

export const toCamelCase = (str: string): string => {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/[^a-zA-Z0-9]+(.)/g, (_match: string, chr: string) => chr.toUpperCase())
    .replace(/^[A-Z]/, (chr: string) => chr.toLowerCase());
};

export const generateToken = (user: JWTPayload): string => {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
    },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
};

