import 'dotenv/config';
import { putBucketCors, getBucketCors } from '../src/services/storage.js';

const rawClientOrigins = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const allowedOrigins = [
  ...new Set(
    rawClientOrigins
      .split(',')
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  ),
];
if (allowedOrigins.length === 0) {
  console.error('Error: CLIENT_ORIGIN must contain at least one non-empty origin.');
  process.exit(1);
}
const bucketName = process.env.B2_BUCKET_NAME || '<bucket-name>';

const s3CorsRules = [
  {
    AllowedOrigins: allowedOrigins,
    AllowedMethods: ['PUT', 'GET', 'HEAD'],
    AllowedHeaders: ['Content-MD5', 'Content-Type'],
    ExposeHeaders: ['ETag'],
    MaxAgeSeconds: 3600,
  },
];

const b2CliCorsRules = [
  {
    corsRuleName: 'file-share-csi-s3-uploads',
    allowedOrigins,
    allowedHeaders: ['content-md5', 'content-type'],
    allowedOperations: ['s3_put', 's3_get', 's3_head'],
    exposeHeaders: ['etag'],
    maxAgeSeconds: 3600,
  },
];

function sanitizeError(err) {
  let msg = err?.message || String(err);
  msg = msg.replace(/https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/gi, '[presigned-url-redacted]');
  msg = msg.replace(/X-Amz-(Signature|Credential)=[^&\s"'<>]+/gi, 'X-Amz-$1=[redacted]');
  for (const secretName of ['B2_ACCESS_KEY_ID', 'B2_SECRET_ACCESS_KEY']) {
    const secretVal = process.env[secretName];
    if (secretVal && secretVal.length > 0) {
      msg = msg.split(secretVal).join(`[${secretName}-redacted]`);
    }
  }
  return msg;
}

async function main() {
  console.log('=== Backblaze B2 S3 CORS Setup ===');
  console.log(`Bucket: ${bucketName}`);
  console.log(`Origins: ${allowedOrigins.join(', ')}`);
  console.log('');

  try {
    await putBucketCors(s3CorsRules);
    console.log('Applied S3 CORS rules successfully.');

    try {
      const confirmed = await getBucketCors();
      console.log('Confirmed bucket CORS rules:');
      console.log(JSON.stringify(confirmed, null, 2));
    } catch (readErr) {
      console.warn(`Warning: CORS rules were written, but getBucketCors() failed: ${sanitizeError(readErr)}`);
    }
  } catch (err) {
    const code = err?.Code || err?.name || 'Error';
    console.error(`Failed to apply bucket CORS rules (${code}): ${sanitizeError(err)}`);
    console.error('');
    if (code === 'AccessDenied' || err?.$metadata?.httpStatusCode === 403) {
      console.error('Your B2 application key may lack the "writeBuckets" capability required to modify bucket CORS rules.');
    } else {
      console.error('If your B2 application key lacks "writeBuckets" permission or the S3 call was rejected, apply the equivalent rule via the B2 CLI using a key that has writeBuckets.');
    }
    console.error('');
    console.error('Equivalent B2 CLI JSON rule:');
    console.error(JSON.stringify(b2CliCorsRules, null, 2));
    console.error('');
    console.error(`Example command:\n  b2 bucket update --cors-rules '${JSON.stringify(b2CliCorsRules)}' ${bucketName} allPrivate`);
    process.exit(1);
  }
}

await main();
