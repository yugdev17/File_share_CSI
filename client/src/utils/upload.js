import SparkMD5 from 'spark-md5';
import { initUpload, getPartUrl, recordPart, completeUpload } from '@/api/client';

export const PART_SIZE = 5 * 1024 * 1024; // 5 MiB

export function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(num) / Math.log(k)), sizes.length - 1));
  return parseFloat((num / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

export async function computeChunkMD5(chunk) {
  const arrayBuffer = await chunk.arrayBuffer();
  const hex = SparkMD5.ArrayBuffer.hash(arrayBuffer);
  return hex;
}

export async function uploadFile({ file, expiresInHours, onProgress, onInit, signal }) {
  const idempotencyKey = crypto.randomUUID();

  // Start the upload
  const upload = await initUpload({
    name: file.name,
    size: file.size,
    mimeType: file.type || 'application/octet-stream',
    partSize: PART_SIZE,
    idempotencyKey,
    expiresInHours,
  });

  const { file: fileRecord, uploadedParts = [] } = upload;
  const fileId = fileRecord?.id;
  if (!fileId) {
    throw new Error('Server did not return a file ID on upload init.');
  }

  onInit?.(fileRecord);

  const uploadedPartNumbers = new Set(uploadedParts.map((p) => p.part_number));

  // Build chunk list
  const chunks = [];
  let offset = 0;
  let partNumber = 1;
  while (offset < file.size) {
    if (!uploadedPartNumbers.has(partNumber)) {
      chunks.push({ partNumber, offset, length: Math.min(PART_SIZE, file.size - offset) });
    }
    offset += PART_SIZE;
    partNumber++;
  }

  if (chunks.length === 0 && file.size > 0) {
    // All parts already uploaded — nothing to do
    onProgress?.(100);
    return completeUpload(fileId);
  }

  let completed = uploadedPartNumbers.size;
  const totalParts = uploadedPartNumbers.size + chunks.length;

  for (const chunk of chunks) {
    if (signal?.aborted) {
      throw new DOMException('Upload aborted', 'AbortError');
    }

    const { partNumber, offset, length } = chunk;
    const chunkBlob = file.slice(offset, offset + length);
    const md5 = await computeChunkMD5(chunkBlob);

    // Get signed URL from backend
    const { url } = await getPartUrl(fileId, partNumber);

    // PUT directly to object store (no extra headers — avoid forbidden Content-Length / unsigned CORS mismatches)
    const putRes = await fetch(url, {
      method: 'PUT',
      body: chunkBlob,
      signal,
    });

    if (!putRes.ok) {
      throw new Error(`Object store rejected part ${partNumber}: ${putRes.status}`);
    }

    const etag = putRes.headers.get('ETag');
    if (!etag) {
      throw new Error(
        'Object store did not return ETag header. Ensure bucket CORS exposes ETag (ExposeHeaders: ["ETag"]).'
      );
    }

    await recordPart(fileId, { partNumber, size: length, md5, etag });

    completed++;
    onProgress?.(Math.round((completed / totalParts) * 100));
  }

  const result = await completeUpload(fileId);
  return result;
}