// src/storage/r2.js
// ═══════════════════════════════════════════════════════════
// Cloudflare R2 object storage adapter (S3-compatible).
// Logical storage buckets and metadata remain in PostgreSQL.
// ═══════════════════════════════════════════════════════════

const {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} = require('@aws-sdk/client-s3');
const {
  getR2Client,
  getR2Config,
  assertR2Config,
} = require('./r2Client');

const BUCKET_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const SEGMENT_RE = /^[^\\/:*?"<>|\u0000-\u001f]+$/;

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function assertBucket(bucket) {
  if (typeof bucket !== 'string' || !BUCKET_RE.test(bucket)) {
    throw badRequest('اسم bucket غير صالح');
  }
}

function safeSegments(fileName) {
  const segments = String(fileName || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment.length > 0);

  if (segments.length === 0) throw badRequest('اسم ملف غير صالح');

  const safe = [];
  for (const segment of segments) {
    if (
      segment === '.' ||
      segment === '..' ||
      !SEGMENT_RE.test(segment)
    ) {
      throw badRequest('مسار ملف غير صالح');
    }
    safe.push(segment);
  }
  return safe;
}

function uploadBucket() {
  const config = assertR2Config({
    needBackupBucket: false,
    needUploadBucket: true,
  });
  return config.uploadBucket;
}

function objectKey(bucket, fileName) {
  assertBucket(bucket);
  const prefix = getR2Config().uploadPrefix || 'uploads';
  return [prefix, bucket, ...safeSegments(fileName)].join('/');
}

async function upload(bucket, fileName, buffer) {
  if (!Buffer.isBuffer(buffer)) throw badRequest('محتوى الملف غير صالح');
  const key = objectKey(bucket, fileName);
  const client = getR2Client();

  await client.send(
    new PutObjectCommand({
      Bucket: uploadBucket(),
      Key: key,
      Body: buffer,
      ContentType: 'application/octet-stream',
    })
  );

  return { key, size: buffer.length };
}

async function download(bucket, fileName) {
  const key = objectKey(bucket, fileName);
  const client = getR2Client();

  try {
    const response = await client.send(
      new GetObjectCommand({
        Bucket: uploadBucket(),
        Key: key,
      })
    );
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  } catch (err) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
      throw new Error('file_not_found');
    }
    throw err;
  }
}

async function remove(bucket, fileName) {
  const key = objectKey(bucket, fileName);
  const client = getR2Client();

  try {
    await client.send(
      new DeleteObjectCommand({
        Bucket: uploadBucket(),
        Key: key,
      })
    );
  } catch (err) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
      return;
    }
    throw err;
  }
}

async function list(bucket, prefix = '') {
  assertBucket(bucket);
  const client = getR2Client();
  const basePrefix = objectKey(bucket, prefix || '__placeholder__').replace(
    /__placeholder__$/,
    ''
  );

  const response = await client.send(
    new ListObjectsV2Command({
      Bucket: uploadBucket(),
      Prefix: basePrefix,
      MaxKeys: 1000,
    })
  );

  return (response.Contents || []).map((item) => ({
    key: item.Key,
    size: item.Size,
    lastModified: item.LastModified,
  }));
}

module.exports = {
  upload,
  download,
  remove,
  list,
};
