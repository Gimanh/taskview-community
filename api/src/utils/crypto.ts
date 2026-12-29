import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { $logger } from '../modules/logget';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function getKey(): Buffer {
    const hex = process.env.ENCRYPTION_KEY;
    if (!hex || hex.length !== 64) {
        throw new Error('ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
    }
    return Buffer.from(hex, 'hex');
}

// A key for one purpose, derived from ENCRYPTION_KEY, so that no feature reuses the encryption key itself
export function deriveKey(context: string): Buffer {
    return createHmac('sha256', getKey()).update(context).digest();
}

export function encrypt(text: string): string {
    const key = getKey();
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decrypt(encrypted: string): string {
    const key = getKey();
    const [ivHex, authTagHex, dataHex] = encrypted.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const data = Buffer.from(dataHex, 'hex');
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function encryptField(value: string | null | undefined): string | null {
    if (!value) return null
    return encrypt(value)
}

export function decryptField(value: string | null): string | null {
    if (!value) return null
    try {
        return decrypt(value)
    } catch {
        $logger.warn('Failed to decrypt field — returning raw value (possible migration or key mismatch)')
        return value
    }
}

export function safeEqual(a: string, b: string): boolean {
    // Hashing first gives equal-length buffers, so the comparison time does not depend on where the inputs differ
    const digestA = createHash('sha256').update(a, 'utf8').digest()
    const digestB = createHash('sha256').update(b, 'utf8').digest()
    return timingSafeEqual(digestA, digestB)
}
