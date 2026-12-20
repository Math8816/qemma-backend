// ═══════════════════════════════════════════════════════════
//  Qemma encrypted backup container (.qbak)
//  Payload: gzip(JSON) → AES-256-GCM
//  Header: QBAK | version | flags | reserved (8 bytes)
//          + random IV (12 bytes) + auth tag (16 bytes)
// ═══════════════════════════════════════════════════════════

const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const MAGIC = Buffer.from('QBAK', 'ascii');
const VERSION = 1;
const FLAG_GZIP = 0x01;
const FLAG_AES_256_GCM = 0x02;
const FLAGS = FLAG_GZIP | FLAG_AES_256_GCM;
const HEADER_LENGTH = 8;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const FALLBACK_DOMAIN = 'qemma-backup-key-v1:';

let warnedFallback = false;
let warnedInvalidKey = false;

function parseConfiguredKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;

  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }

  const decoded = Buffer.from(raw, 'base64');
  if (decoded.length === 32) {
    return decoded;
  }

  if (Buffer.byteLength(raw, 'utf8') === 32) {
    return Buffer.from(raw, 'utf8');
  }

  throw new Error(
    'BACKUP_ENCRYPTION_KEY must be 32 bytes (base64, hex, or a 32-character string)'
  );
}

function deriveFallbackKey() {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) return null;
  return crypto
    .createHash('sha256')
    .update(`${FALLBACK_DOMAIN}${jwtSecret}`, 'utf8')
    .digest();
}

function getPrimaryKey() {
  if (process.env.BACKUP_ENCRYPTION_KEY) {
    try {
      return parseConfiguredKey(process.env.BACKUP_ENCRYPTION_KEY);
    } catch (err) {
      // A malformed dedicated key cannot have produced readable backups.
      // Fall back to the existing JWT-derived key instead of making every
      // backup operation fail.
      if (!warnedInvalidKey) {
        warnedInvalidKey = true;
        console.warn(
          '⚠️ BACKUP_ENCRYPTION_KEY is invalid; using the JWT_SECRET-derived fallback key: ' +
            err.message
        );
      }
    }
  }

  const fallback = deriveFallbackKey();
  if (!fallback) {
    throw new Error(
      'Backup encryption key is not configured (BACKUP_ENCRYPTION_KEY or JWT_SECRET)'
    );
  }

  if (!warnedFallback) {
    warnedFallback = true;
    console.warn(
      '⚠️ Backup encryption is using a key derived from JWT_SECRET. ' +
        'Set a dedicated BACKUP_ENCRYPTION_KEY in production.'
    );
  }

  return fallback;
}

function getDecryptionKeys() {
  const keys = [];
  try {
    keys.push(getPrimaryKey());
  } catch {
    // A dedicated key may still be unavailable; the JWT fallback may work.
  }

  const fallback = deriveFallbackKey();
  if (fallback) {
    keys.push(fallback);
  }

  const unique = [];
  const seen = new Set();
  for (const key of keys) {
    const fingerprint = key.toString('hex');
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    unique.push(key);
  }
  return unique;
}

function buildHeader() {
  const header = Buffer.alloc(HEADER_LENGTH);
  MAGIC.copy(header, 0);
  header[4] = VERSION;
  header[5] = FLAGS;
  header[6] = 0;
  header[7] = 0;
  return header;
}

async function encode(data) {
  const key = getPrimaryKey();
  const json = JSON.stringify(data);
  const compressed = await gzip(Buffer.from(json, 'utf8'), { level: 9 });
  const header = buildHeader();
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_LENGTH,
  });
  cipher.setAAD(header);

  const ciphertext = Buffer.concat([
    cipher.update(compressed),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([header, iv, tag, ciphertext]);
}

function isQbak(buffer) {
  if (!buffer || buffer.length < HEADER_LENGTH) return false;
  return buffer.subarray(0, MAGIC.length).equals(MAGIC);
}

async function decryptWithKey(buffer, key) {
  const header = buffer.subarray(0, HEADER_LENGTH);
  const ivStart = HEADER_LENGTH;
  const tagStart = ivStart + IV_LENGTH;
  const dataStart = tagStart + TAG_LENGTH;
  const iv = buffer.subarray(ivStart, tagStart);
  const tag = buffer.subarray(tagStart, dataStart);
  const ciphertext = buffer.subarray(dataStart);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_LENGTH,
  });
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  const compressed = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return gunzip(compressed);
}

async function decode(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    buffer = Buffer.from(buffer || []);
  }

  if (buffer.length < HEADER_LENGTH + IV_LENGTH + TAG_LENGTH) {
    throw new Error('Invalid backup file');
  }
  if (!isQbak(buffer)) {
    throw new Error('Invalid backup file signature');
  }

  const version = buffer[4];
  const flags = buffer[5];
  if (version !== VERSION) {
    throw new Error(`Unsupported backup file version: ${version}`);
  }
  if (flags !== FLAGS) {
    throw new Error('Unsupported backup file flags');
  }

  const keys = getDecryptionKeys();
  if (keys.length === 0) {
    throw new Error('Backup encryption key is not configured');
  }

  let lastError = null;
  for (const key of keys) {
    try {
      const jsonBuffer = await decryptWithKey(buffer, key);
      let data;
      try {
        data = JSON.parse(jsonBuffer.toString('utf8'));
      } catch {
        throw new Error('Decrypted backup contains invalid JSON');
      }
      return data;
    } catch (err) {
      lastError = err;
      if (err.message === 'Decrypted backup contains invalid JSON') {
        throw err;
      }
    }
  }

  throw new Error(
    `Unable to decrypt backup file (wrong key or corrupted file${
      lastError?.message ? `: ${lastError.message}` : ''
    })`
  );
}

function getKeySource() {
  try {
    if (parseConfiguredKey(process.env.BACKUP_ENCRYPTION_KEY)) {
      return 'dedicated';
    }
  } catch {
    // Invalid dedicated key: getPrimaryKey() uses the JWT fallback.
  }
  if (process.env.JWT_SECRET) return 'jwt-fallback';
  return 'missing';
}

module.exports = {
  encode,
  decode,
  isQbak,
  getKeySource,
  MAGIC,
  VERSION,
  FLAGS,
};
