import crypto from 'crypto';

const V2_PREFIX = 'enc:v2:';
const V1_PREFIX = 'enc:';
const V2_HKDF_INFO = Buffer.from('scraft-config-secret-v2', 'utf8');
let warnedFallbackInProd = false;

// Read secret at request time so dotenv has loaded before we use it.
function getConfigEncryptionSecret(): string {
  const dedicated =
    String(process.env.CONFIG_ENCRYPTION_KEY || '').trim() ||
    String(process.env.SMTP_PASSWORD_ENCRYPTION_KEY || '').trim();
  if (dedicated) return dedicated;

  const fallback = String(process.env.JWT_SECRET || '').trim();
  if (fallback && process.env.NODE_ENV === 'production' && !warnedFallbackInProd) {
    warnedFallbackInProd = true;
    console.warn(
      '[Crypto] CONFIG_ENCRYPTION_KEY / SMTP_PASSWORD_ENCRYPTION_KEY is not set; falling back to JWT_SECRET. Set a dedicated encryption key for key separation and safe JWT rotation.'
    );
  }
  return fallback;
}

function getSecretOrThrow(): string {
  const secret = getConfigEncryptionSecret();
  if (!secret) {
    throw new Error('Missing CONFIG_ENCRYPTION_KEY / SMTP_PASSWORD_ENCRYPTION_KEY / JWT_SECRET for secret encryption');
  }
  return secret;
}

function deriveV2Key(secret: string, salt: Buffer): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, V2_HKDF_INFO, 32)
  );
}

function deriveLegacyV1Key(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptConfigSecret(value: string): string {
  const plaintext = String(value || '');
  if (!plaintext) {
    throw new Error('Cannot encrypt an empty secret');
  }

  const secret = getSecretOrThrow();
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveV2Key(secret, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const packed = Buffer.concat([salt, iv, tag, ciphertext]).toString('base64url');
  return `${V2_PREFIX}${packed}`;
}

export function decryptConfigSecret(value: string): string {
  const stored = String(value || '');
  if (!stored) return '';

  if (stored.startsWith(V2_PREFIX)) {
    const secret = getSecretOrThrow();
    const raw = Buffer.from(stored.slice(V2_PREFIX.length), 'base64url');
    if (raw.length < 16 + 12 + 16 + 1) {
      throw new Error('Invalid encrypted config secret payload');
    }

    const salt = raw.subarray(0, 16);
    const iv = raw.subarray(16, 28);
    const tag = raw.subarray(28, 44);
    const ciphertext = raw.subarray(44);

    const key = deriveV2Key(secret, salt);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  if (stored.startsWith(V1_PREFIX)) {
    const secret = getSecretOrThrow();
    const raw = Buffer.from(stored.slice(V1_PREFIX.length), 'base64url');
    if (raw.length < 12 + 16 + 1) {
      throw new Error('Invalid encrypted SMTP secret payload');
    }

    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);

    const key = deriveLegacyV1Key(secret);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  throw new Error('Unencrypted config secret payload is not permitted');
}
