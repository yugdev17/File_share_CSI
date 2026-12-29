import SparkMD5 from 'spark-md5';
import { initUpload, getPartUrl, recordPart, completeUpload } from '@/api/client';

export const PART_SIZE = 8 * 1024 * 1024; // 8 MiB
export const MAX_FILE_SIZE = 500 * 1024 * 1024; // 500 MiB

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
  const rawBinary = SparkMD5.ArrayBuffer.hash(arrayBuffer, true);
  return btoa(rawBinary);
}

export async function uploadFile({ file, expiresInHours = 24, idempotencyKey: providedKey, onProgress, onInit, signal }) {
  if (!file || file.size <= 0) {
    throw new Error('File cannot be empty (0 bytes)');
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error('File must be 500 MB or smaller');
  }

  const idempotencyKey = providedKey || crypto.randomUUID();

  // Slice one 8 MiB chunk at a time to build the manifest
  const allChunks = [];
  const manifestParts = [];
  let offset = 0;
  let partNumber = 1;
  while (offset < file.size) {
    if (signal?.aborted) {
      throw new DOMException('Upload aborted', 'AbortError');
    }
    const length = Math.min(PART_SIZE, file.size - offset);
    const chunkBlob = file.slice(offset, offset + length);
    const md5 = await computeChunkMD5(chunkBlob);
    manifestParts.push({ partNumber, size: length, md5 });
    allChunks.push({ partNumber, offset, length, md5 });
    offset += PART_SIZE;
    partNumber++;
  }

  if (signal?.aborted) {
    throw new DOMException('Upload aborted', 'AbortError');
  }

  // Start the upload with the verified part manifest
  const upload = await initUpload({
    name: file.name,
    size: file.size,
    mimeType: file.type || 'application/octet-stream',
    partSize: PART_SIZE,
    idempotencyKey,
    expiresInHours,
    parts: manifestParts,
  });

  const { file: fileRecord, uploadedParts = [] } = upload;
  const fileId = fileRecord?.id;
  if (!fileId) {
    throw new Error('Server did not return a file ID on upload init.');
  }

  onInit?.(fileRecord);

  const uploadedPartNumbers = new Set(uploadedParts.map((p) => Number(p.part_number)));
  const pendingChunks = allChunks.filter((c) => !uploadedPartNumbers.has(c.partNumber));

  if (pendingChunks.length === 0) {
    // All parts already uploaded — nothing to do
    onProgress?.(100);
    if (signal?.aborted) {
      throw new DOMException('Upload aborted', 'AbortError');
    }
    return completeUpload(fileId);
  }

  let completed = uploadedPartNumbers.size;
  const totalParts = allChunks.length;

  for (const chunk of pendingChunks) {
    if (signal?.aborted) {
      throw new DOMException('Upload aborted', 'AbortError');
    }

    // Get signed URL from backend bound to manifest Content-MD5 and Content-Length
    const { url, contentMd5 } = await getPartUrl(fileId, chunk.partNumber);
    const effectiveMd5 = contentMd5 || chunk.md5;
    const chunkBlob = file.slice(chunk.offset, chunk.offset + chunk.length);

    // PUT directly to object store with signed Content-MD5 header
    const putRes = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-MD5': effectiveMd5 },
      body: chunkBlob,
      signal,
    });

    if (!putRes.ok) {
      throw new Error(
        putRes.status === 400
          ? `Integrity check failed on part ${chunk.partNumber} (corrupted data rejected by storage)`
          : `Object store rejected part ${chunk.partNumber}: ${putRes.status}`
      );
    }

    const etag = putRes.headers.get('ETag');
    if (!etag) {
      throw new Error(
        'Object store did not return ETag header. Ensure bucket CORS exposes ETag (ExposeHeaders: ["ETag"]).'
      );
    }

    await recordPart(fileId, { partNumber: chunk.partNumber, size: chunk.length, md5: effectiveMd5, etag });

    completed++;
    onProgress?.(Math.round((completed / totalParts) * 100));
  }

  if (signal?.aborted) {
    throw new DOMException('Upload aborted', 'AbortError');
  }
  return await completeUpload(fileId);
}