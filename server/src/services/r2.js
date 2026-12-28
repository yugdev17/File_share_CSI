import {
  S3Client,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  GetObjectCommand,
  DeleteObjectCommand
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

let s3Client = null;

function getClient() {
  const { R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = process.env;

  if (!R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) {
    throw new Error('R2 environment variables are not fully configured (R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME).');
  }

  if (!s3Client) {
    s3Client = new S3Client({
      endpoint: R2_ENDPOINT,
      region: 'auto',
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
      },
      // Cloudflare R2 requires this for some operations to work correctly with signed URLs
      forcePathStyle: true,
    });
  }
  return s3Client;
}

export async function createMultipartUpload({ key, contentType }) {
  const client = getClient();
  const command = new CreateMultipartUploadCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: key,
    ContentType: contentType,
  });
  const response = await client.send(command);
  return response.UploadId;
}

export async function getUploadPartUrl({ key, uploadId, partNumber, expiresIn = 900 }) {
  const client = getClient();
  const command = new UploadPartCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: key,
    UploadId: uploadId,
    PartNumber: partNumber,
  });
  return await getSignedUrl(client, command, { expiresIn });
}

export async function completeMultipartUpload({ key, uploadId, parts }) {
  const client = getClient();
  // R2 requires parts to be sorted by PartNumber ascending
  const sortedParts = [...parts].sort((a, b) => a.PartNumber - b.PartNumber);
  
  const command = new CompleteMultipartUploadCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: key,
    UploadId: uploadId,
    MultipartUpload: {
      Parts: sortedParts.map(p => ({
        ETag: p.ETag,
        PartNumber: p.PartNumber
      }))
    },
  });
  return await client.send(command);
}

export async function abortMultipartUpload({ key, uploadId }) {
  const client = getClient();
  const command = new AbortMultipartUploadCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: key,
    UploadId: uploadId,
  });
  return await client.send(command);
}

export async function getDownloadUrl({ key, filename, expiresIn = 300 }) {
  const client = getClient();
  // Sanitize filename for Content-Disposition: strip quotes, carriage returns, and newlines
  const safeName = filename.replace(/[\\"\r\n]/g, '_').trim();
  
  const command = new GetObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: key,
    ResponseContentDisposition: `attachment; filename="${safeName}"`,
  });
  return await getSignedUrl(client, command, { expiresIn });
}

export async function deleteObject({ key }) {
  const client = getClient();
  const command = new DeleteObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: key,
  });
  return await client.send(command);
}
