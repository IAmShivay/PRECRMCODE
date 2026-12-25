/**
 * Client-side password hashing is intentionally disabled.
 * Submit plaintext passwords over HTTPS to the backend auth API, which hashes
 * passwords with salted scrypt.
 */
export function hashPassword(_password: string): string {
  throw new Error('Client-side password hashing is disabled; submit passwords over HTTPS to the auth API.');
}

/**
 * Client-side password verification is intentionally disabled.
 */
export function verifyPassword(_plainTextPassword: string, _hashedPassword: string): boolean {
  throw new Error('Client-side password verification is disabled; authenticate via the auth API.');
}
