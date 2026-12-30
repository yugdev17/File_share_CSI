import {
  S3Client,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListPartsCommand,
  HeadObjectCommand,
  GetBucketCorsCommand,
  PutBucketCorsCommand
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

let s3Client = null;

function getClient() {
  const { B2_ENDPOINT, B2_ACCESS_KEY_ID, B2_SECRET_ACCESS_KEY, B2_BUCKET_NAME, B2_REGION } = process.env;

  if (!B2_ENDPOINT || !B2_ACCESS_KEY_ID || !B2_SECRET_ACCESS_KEY || !B2_BUCKET_NAME || !B2_REGION) {
    throw new Error('B2 environment variables are not fully configured (B2_ENDPOINT, B2_ACCESS_KEY_ID, B2_SECRET_ACCESS_KEY, B2_BUCKET_NAME, B2_REGION).');
  }

  if (!s3Client) {
    s3Client = new S3Client({
      endpoint: B2_ENDPOINT,
      region: B2_REGION,
      credentials: {
        accessKeyId: B2_ACCESS_KEY_ID,
        secretAccessKey: B2_SECRET_ACCESS_KEY,
      },
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
  }
  return s3Client;
}

export async function createMultipartUpload({ key, contentType }) {
  const client = getClient();
  const command = new CreateMultipartUploadCommand({
    Bucket: process.env.B2_BUCKET_NAME,
    Key: key,
    ContentType: contentType,
  });
  const response = await client.send(command);
  return response.UploadId;
}

export async function getUploadPartUrl({ key, uploadId, partNumber, contentMd5, contentLength, expiresIn = 900 }) {
  const client = getClient();
  const params = {
    Bucket: process.env.B2_BUCKET_NAME,
    Key: key,
    UploadId: uploadId,
    PartNumber: partNumber,
  };

  if (typeof contentMd5 === 'string' && contentMd5.length > 0) {
    params.ContentMD5 = contentMd5;
  }

  if (contentLength !== undefined && contentLength !== null) {
    if (!Number.isInteger(contentLength) || contentLength <= 0) {
      throw new Error(`Invalid contentLength: expected a positive integer, got ${contentLength}`);
    }
    params.ContentLength = contentLength;
  }

  const command = new UploadPartCommand(params);
  return await getSignedUrl(client, command, { expiresIn });
}

export async function listParts({ key, uploadId }) {
  const client = getClient();
  const parts = [];
  let partNumberMarker;

  do {
    const params = {
      Bucket: process.env.B2_BUCKET_NAME,
      Key: key,
      UploadId: uploadId,
    };
    if (partNumberMarker !== undefined) {
      params.PartNumberMarker = partNumberMarker;
    }

    const res = await client.send(new ListPartsCommand(params));
    if (Array.isArray(res.Parts)) {
      for (const p of res.Parts) {
        parts.push({
          PartNumber: p.PartNumber,
          ETag: p.ETag,
          Size: p.Size,
        });
      }
    }

    if (res.IsTruncated && res.NextPartNumberMarker !== undefined) {
      partNumberMarker = res.NextPartNumberMarker;
    } else {
      break;
    }
  } while (true);

  return parts.sort((a, b) => a.PartNumber - b.PartNumber);
}

export async function headObject({ key }) {
  const client = getClient();
  const res = await client.send(new HeadObjectCommand({
    Bucket: process.env.B2_BUCKET_NAME,
    Key: key,
  }));
  return {
    contentLength: res.ContentLength,
    contentType: res.ContentType,
    eTag: res.ETag,
  };
}

export async function getBucketCors() {
  const client = getClient();
  try {
    const res = await client.send(new GetBucketCorsCommand({
      Bucket: process.env.B2_BUCKET_NAME,
    }));
    return res.CORSRules || [];
  } catch (err) {
    if (err?.name === 'NoSuchCORSConfiguration' || err?.Code === 'NoSuchCORSConfiguration') {
      return [];
    }
    throw err;
  }
}

export async function putBucketCors(corsRules) {
  if (!Array.isArray(corsRules) || corsRules.length === 0) {
    throw new Error('Invalid corsRules: expected a non-empty array of S3 CORS rules.');
  }
  const client = getClient();
  return await client.send(new PutBucketCorsCommand({
    Bucket: process.env.B2_BUCKET_NAME,
    CORSConfiguration: {
      CORSRules: corsRules,
    },
  }));
}

export async function completeMultipartUpload({ key, uploadId, parts }) {
  const client = getClient();
  // Parts must be sorted by PartNumber ascending
  const sortedParts = [...parts].sort((a, b) => a.PartNumber - b.PartNumber);
  
  const command = new CompleteMultipartUploadCommand({
    Bucket: process.env.B2_BUCKET_NAME,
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
    Bucket: process.env.B2_BUCKET_NAME,
    Key: key,
    UploadId: uploadId,
  });
  return await client.send(command);
}

export async function getDownloadUrl({ key, filename, expiresIn = 300 }) {
  const client = getClient();
  // Sanitize filename for Content-Disposition: strip quotes, carriage returns, and newlines
  const safeName = String(filename ?? '').replace(/[\\"\r\n]/g, '_').trim() || 'download';
  
  const command = new GetObjectCommand({
    Bucket: process.env.B2_BUCKET_NAME,
    Key: key,
    ResponseContentDisposition: `attachment; filename="${safeName}"`,
  });
  return await getSignedUrl(client, command, { expiresIn });
}

export async function deleteObject({ key }) {
  const client = getClient();
  const command = new DeleteObjectCommand({
    Bucket: process.env.B2_BUCKET_NAME,
    Key: key,
  });
  return await client.send(command);
}
