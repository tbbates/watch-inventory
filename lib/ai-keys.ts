import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function secretKey(secret = process.env.AI_KEYS_SECRET ?? '') {
  const key = Buffer.from(secret, 'base64');
  if (key.length !== 32) throw new Error('AI_KEYS_SECRET must be 32 bytes, base64 encoded.');
  return key;
}

export const aiKeysConfigured = () => {
  try {
    secretKey();
    return true;
  } catch {
    return false;
  }
};

// The user id is associated data, so a ciphertext can't be moved to another member's row.
export function encryptKey(plain: string, userId: string, secret?: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretKey(secret), iv);
  cipher.setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

export function decryptKey(stored: string, userId: string, secret?: string) {
  const [version, iv, tag, data] = stored.split(':');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unreadable stored key.');
  const decipher = createDecipheriv('aes-256-gcm', secretKey(secret), Buffer.from(iv, 'base64'), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

export const keyHint = (plain: string) => plain.trim().slice(-4);
