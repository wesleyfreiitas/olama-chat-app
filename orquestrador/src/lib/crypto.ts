import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config';

function key(): Buffer {
  const buf = Buffer.from(config.SECRETS_KEY, 'base64');
  if (buf.length !== 32) throw new Error('SECRETS_KEY ausente ou inválida: precisa ser 32 bytes em base64 (openssl rand -base64 32)');
  return buf;
}

/** AES-256-GCM. Formato: base64(iv[12] | tag[16] | ciphertext). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}

export function decryptSecret(payload: string): string {
  const buf = Buffer.from(payload, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

export function generateApiKey(): string {
  return `orq_${randomBytes(32).toString('base64url')}`;
}

/** API keys têm alta entropia, então um SHA-256 simples basta (não precisa de KDF lento). */
export function hashApiKey(apiKey: string): string {
  return createHash('sha256').update(apiKey, 'utf8').digest('hex');
}
