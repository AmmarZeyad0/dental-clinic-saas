import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config.js';

/**
 * Encrypts small secrets (a clinic's JoFotara Secret-Key) before they go into
 * the database, with a key that lives outside it (DATA_ENCRYPTION_KEY, from
 * Secrets Manager in production). A database dump alone does not reveal them.
 */
function key(): Buffer {
  const raw = config.dataEncryptionKey;
  if (raw) {
    const k = Buffer.from(raw, 'base64');
    if (k.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
    return k;
  }
  if (config.isProd) throw new Error('DATA_ENCRYPTION_KEY is not set');
  // Development and tests only: a fixed key, so local data survives restarts.
  return createHash('sha256').update('clinic-dev-only-key').digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

export function decryptSecret(stored: string): string {
  const [v, iv, tag, data] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('Unreadable encrypted value');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
