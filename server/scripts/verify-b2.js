import 'dotenv/config';
import crypto from 'crypto';
import {
  createMultipartUpload,
  getUploadPartUrl,
  completeMultipartUpload,
  abortMultipartUpload,
  getDownloadUrl,
  deleteObject,
  listParts,
  headObject,
  getBucketCors,
} from '../src/services/storage.js';

const REQUIRED_ENV_VARS = [
  'B2_ENDPOINT',
  'B2_ACCESS_KEY_ID',
  'B2_SECRET_ACCESS_KEY',
  'B2_BUCKET_NAME',
  'B2_REGION',
];

const PART1_SIZE = 5 * 1024 * 1024; // 5 MiB
const PART2_SIZE = 64 * 1024; // 64 KiB
const clientOrigin = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const key = `_verify/b2-check-${crypto.randomUUID()}.bin`;

const results = [];

function record(id, label, passed, detail = '') {
  results.push({ id, label, passed, detail });
  const tag = passed ? 'PASS' : 'FAIL';
  console.log(`[${tag}] Check ${id}: ${label}${detail ? ` — ${detail}` : ''}`);
}

function makePatternBuffer(size, seed = 17) {
  const tile = Buffer.alloc(1024);
  for (let i = 0; i < tile.length; i++) {
    tile[i] = (i * 31 + seed) & 0xff;
  }
  const buf = Buffer.allocUnsafe(size);
  for (let offset = 0; offset < size; offset += tile.length) {
    const remaining = size - offset;
    tile.copy(buf, offset, 0, Math.min(tile.length, remaining));
  }
  return buf;
}

function md5Base64(buf) {
  return crypto.createHash('md5').update(buf).digest('base64');
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function normalizeEtag(etag) {
  return typeof etag === 'string' ? etag.trim().replace(/^"+|"+$/g, '').toLowerCase() : '';
}

function parseHeaderList(value) {
  if (!value || typeof value !== 'string') return [];
  return value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function sanitizeError(err) {
  let msg = err?.message || String(err);
  // Strip any query string fragments that could contain signatures
  msg = msg.replace(/https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/gi, '[presigned-url-redacted]');
  // Scrub bare SigV4 signature/credential parameters if present
  msg = msg.replace(/X-Amz-(Signature|Credential)=[^&\s"'<>]+/gi, 'X-Amz-$1=[redacted]');
  // Scrub literal secret values when configured
  for (const secretName of ['B2_ACCESS_KEY_ID', 'B2_SECRET_ACCESS_KEY']) {
    const secretVal = process.env[secretName];
    if (secretVal && secretVal.length > 0) {
      msg = msg.split(secretVal).join(`[${secretName}-redacted]`);
    }
  }
  return msg;
}

function extractXmlErrorCode(bodyText) {
  if (!bodyText) return '';
  const codeMatch = bodyText.match(/<Code>([^<]{1,80})<\/Code>/i);
  return codeMatch ? codeMatch[1].trim() : '';
}

function extractXmlErrorSummary(bodyText) {
  if (!bodyText) return '';
  const code = extractXmlErrorCode(bodyText);
  const msgMatch = bodyText.match(/<Message>([^<]{1,140})<\/Message>/i);
  let summary;
  if (code || msgMatch) {
    const parts = [];
    if (code) parts.push(`Code=${code}`);
    if (msgMatch) parts.push(`Message=${msgMatch[1].trim()}`);
    summary = parts.join(' ');
  } else {
    summary = bodyText.replace(/\s+/g, ' ').trim().slice(0, 120);
  }
  return sanitizeError(summary);
}

function safeEndpointHostname(rawEndpoint) {
  try {
    return new URL(rawEndpoint).hostname;
  } catch {
    return '<invalid-endpoint-url>';
  }
}

function singleOriginMatches(allowOriginValue, targetOrigin) {
  if (!allowOriginValue || typeof allowOriginValue !== 'string') return false;
  const norm = allowOriginValue.trim().toLowerCase();
  return norm === '*' || norm === targetOrigin.toLowerCase();
}

function originMatches(allowedOrigins, targetOrigin) {
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) return false;
  return allowedOrigins.some((entry) => singleOriginMatches(String(entry), targetOrigin));
}

function tokenListIncludes(list, token) {
  const norm = token.toLowerCase();
  return list.includes('*') || list.includes(norm);
}

async function main() {
  let uploadId = null;
  let completed = false;
  let p1Buf = null;
  let p2Buf = null;
  let p1Md5 = null;
  let p2Md5 = null;
  let p1Etag = null;
  let p2Etag = null;
  let p2Url = null;
  let downloadUrl = null;
  let putExposeHeaders = [];

  console.log('=== Backblaze B2 Verification ===');
  console.log(`Bucket:   ${process.env.B2_BUCKET_NAME || '<unset>'}`);
  console.log(`Region:   ${process.env.B2_REGION || '<unset>'}`);
  console.log(`Endpoint: ${process.env.B2_ENDPOINT ? safeEndpointHostname(process.env.B2_ENDPOINT) : '<unset>'}`);
  console.log(`Origin:   ${clientOrigin}`);
  console.log(`Temp key: ${key}`);
  console.log('');

  try {
    // Check 1: Config & Multipart Init
    const missing = REQUIRED_ENV_VARS.filter((name) => !process.env[name] || !process.env[name].trim());
    if (missing.length > 0) {
      record('1', 'Config & Multipart Init', false, `Missing env vars: ${missing.join(', ')}`);
      return;
    }

    try {
      uploadId = await createMultipartUpload({
        key,
        contentType: 'application/octet-stream',
      });
      if (!uploadId) {
        record('1', 'Config & Multipart Init', false, 'createMultipartUpload returned empty uploadId');
        return;
      }
      record('1', 'Config & Multipart Init', true, 'All 5 B2_* vars set; multipart upload created');
    } catch (err) {
      record('1', 'Config & Multipart Init', false, sanitizeError(err));
      return;
    }

    // Check 2: Signed Part 1 Upload (5 MiB, valid Content-MD5 + Content-Length)
    try {
      p1Buf = makePatternBuffer(PART1_SIZE, 17);
      p1Md5 = md5Base64(p1Buf);

      const p1Url = await getUploadPartUrl({
        key,
        uploadId,
        partNumber: 1,
        contentMd5: p1Md5,
        contentLength: p1Buf.length,
      });

      const signedHeadersRaw = new URL(p1Url).searchParams.get('X-Amz-SignedHeaders') || '';
      const signedHeaders = signedHeadersRaw
        .split(';')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);

      const hasMd5 = signedHeaders.includes('content-md5');
      const hasLength = signedHeaders.includes('content-length');
      const hasCrc32 = signedHeaders.includes('x-amz-checksum-crc32');

      console.log(`       Part 1 X-Amz-SignedHeaders: ${signedHeadersRaw || '<none>'}`);

      const putRes = await fetch(p1Url, {
        method: 'PUT',
        headers: {
          Origin: clientOrigin,
          'Content-MD5': p1Md5,
        },
        body: p1Buf,
      });

      p1Etag = putRes.headers.get('etag');
      const exposeRaw = putRes.headers.get('access-control-expose-headers') || '';
      putExposeHeaders = parseHeaderList(exposeRaw);

      console.log(`       Part 1 HTTP status: ${putRes.status}, bytes=${p1Buf.length}, ETag=${p1Etag || '<missing>'}`);
      console.log(`       Part 1 access-control-expose-headers: ${exposeRaw || '<none>'}`);

      const problems = [];
      if (!hasMd5) problems.push('missing content-md5 in X-Amz-SignedHeaders');
      if (!hasLength) problems.push('missing content-length in X-Amz-SignedHeaders');
      if (hasCrc32) problems.push('unexpected x-amz-checksum-crc32 in X-Amz-SignedHeaders');
      if (!putRes.ok) {
        const bodyText = await putRes.text();
        problems.push(`PUT failed with HTTP ${putRes.status} (${extractXmlErrorSummary(bodyText)})`);
      } else {
        await putRes.arrayBuffer();
      }
      if (!p1Etag) problems.push('missing ETag response header');

      if (problems.length > 0) {
        record('2', 'Signed Part 1 Upload (5 MiB)', false, problems.join('; '));
      } else {
        record('2', 'Signed Part 1 Upload (5 MiB)', true, `HTTP ${putRes.status}, ${p1Buf.length} bytes, ETag=${p1Etag}`);
      }
    } catch (err) {
      record('2', 'Signed Part 1 Upload (5 MiB)', false, sanitizeError(err));
    }

    // Check 3: Integrity Rejection Tests (Part 2, 64 KiB)
    p2Buf = makePatternBuffer(PART2_SIZE, 53);
    p2Md5 = md5Base64(p2Buf);

    try {
      p2Url = await getUploadPartUrl({
        key,
        uploadId,
        partNumber: 2,
        contentMd5: p2Md5,
        contentLength: p2Buf.length,
      });
    } catch (err) {
      record('3a', 'Reject Wrong MD5', false, `Failed to sign Part 2 URL: ${sanitizeError(err)}`);
      record('3b', 'Reject Wrong Content-Length', false, `Failed to sign Part 2 URL: ${sanitizeError(err)}`);
    }

    if (p2Url) {
      // 3a: Wrong MD5 (same length, 1 byte flipped)
      try {
        const expectedMd5Codes = new Set(['baddigest', 'invaliddigest', 'signaturedoesnotmatch', 'xamzcontentmd5mismatch']);
        const badMd5Buf = Buffer.from(p2Buf);
        badMd5Buf[0] ^= 0xff;
        const badMd5Res = await fetch(p2Url, {
          method: 'PUT',
          headers: {
            Origin: clientOrigin,
            'Content-MD5': p2Md5,
          },
          body: badMd5Buf,
        });
        const bodyText = await badMd5Res.text();
        const code = extractXmlErrorCode(bodyText);
        const snippet = extractXmlErrorSummary(bodyText);
        const statusOk = badMd5Res.status === 400 || badMd5Res.status === 403;
        const codeOk = !code || expectedMd5Codes.has(code.toLowerCase());

        if (statusOk && codeOk) {
          record('3a', 'Reject Wrong MD5', true, `Rejected with HTTP ${badMd5Res.status}${snippet ? ` (${snippet})` : ''}`);
        } else if (statusOk && !codeOk) {
          record('3a', 'Reject Wrong MD5', false, `Rejected with HTTP ${badMd5Res.status} but unexpected XML Code="${code}" (${snippet})`);
        } else {
          record('3a', 'Reject Wrong MD5', false, `Expected HTTP 400/403 integrity rejection, got HTTP ${badMd5Res.status}${snippet ? ` (${snippet})` : ''}`);
        }
      } catch (err) {
        record('3a', 'Reject Wrong MD5', false, sanitizeError(err));
      }

      // 3b: Wrong Content-Length (1 byte longer)
      try {
        const expectedLenCodes = new Set(['signaturedoesnotmatch', 'invalidcontentlength', 'baddigest', 'invaliddigest', 'incompletebody', 'missingcontentlength']);
        const badLenBuf = Buffer.alloc(p2Buf.length + 1);
        p2Buf.copy(badLenBuf, 0);
        badLenBuf[p2Buf.length] = 0xaa;
        const badLenRes = await fetch(p2Url, {
          method: 'PUT',
          headers: {
            Origin: clientOrigin,
            'Content-MD5': p2Md5,
          },
          body: badLenBuf,
        });
        const bodyText = await badLenRes.text();
        const code = extractXmlErrorCode(bodyText);
        const snippet = extractXmlErrorSummary(bodyText);
        const statusOk = badLenRes.status === 400 || badLenRes.status === 403;
        const codeOk = !code || expectedLenCodes.has(code.toLowerCase());

        if (statusOk && codeOk) {
          record('3b', 'Reject Wrong Content-Length', true, `Rejected with HTTP ${badLenRes.status}${snippet ? ` (${snippet})` : ''}`);
        } else if (statusOk && !codeOk) {
          record('3b', 'Reject Wrong Content-Length', false, `Rejected with HTTP ${badLenRes.status} but unexpected XML Code="${code}" (${snippet})`);
        } else {
          record('3b', 'Reject Wrong Content-Length', false, `Expected HTTP 400/403 integrity rejection, got HTTP ${badLenRes.status}${snippet ? ` (${snippet})` : ''}`);
        }
      } catch (err) {
        record('3b', 'Reject Wrong Content-Length', false, sanitizeError(err));
      }
    }

    // Check 4: Resume Reconciliation (ListParts) + Valid Part 2 Upload
    try {
      const beforeParts = await listParts({ key, uploadId });
      const listedP1 = beforeParts.find((p) => p.PartNumber === 1);
      const listedP2Before = beforeParts.find((p) => p.PartNumber === 2);

      const problems = [];
      if (!listedP1) {
        problems.push('Part 1 missing from initial ListParts');
      } else {
        if (listedP1.Size !== p1Buf.length) {
          problems.push(`Part 1 Size mismatch: expected ${p1Buf.length}, got ${listedP1.Size}`);
        }
        if (p1Etag && normalizeEtag(listedP1.ETag) !== normalizeEtag(p1Etag)) {
          problems.push(`Part 1 ETag mismatch: PUT=${p1Etag}, ListParts=${listedP1.ETag}`);
        }
      }
      if (listedP2Before) {
        problems.push(`Part 2 unexpectedly present before valid upload (ETag=${listedP2Before.ETag})`);
      }

      console.log(`       ListParts before Part 2: [${beforeParts.map((p) => `#${p.PartNumber} (${p.Size}B, ETag=${p.ETag})`).join(', ')}]`);

      if (!p2Url) {
        problems.push('Part 2 presigned URL unavailable');
      } else {
        const p2Res = await fetch(p2Url, {
          method: 'PUT',
          headers: {
            Origin: clientOrigin,
            'Content-MD5': p2Md5,
          },
          body: p2Buf,
        });
        p2Etag = p2Res.headers.get('etag');
        if (!p2Res.ok) {
          const bodyText = await p2Res.text();
          problems.push(`Valid Part 2 PUT failed with HTTP ${p2Res.status} (${extractXmlErrorSummary(bodyText)})`);
        } else {
          await p2Res.arrayBuffer();
        }
        if (!p2Etag) {
          problems.push('Part 2 PUT missing ETag response header');
        }
      }

      const afterParts = await listParts({ key, uploadId });
      const afterP1 = afterParts.find((p) => p.PartNumber === 1);
      const afterP2 = afterParts.find((p) => p.PartNumber === 2);

      console.log(`       ListParts after Part 2:  [${afterParts.map((p) => `#${p.PartNumber} (${p.Size}B, ETag=${p.ETag})`).join(', ')}]`);

      if (!afterP1) {
        problems.push('Part 1 missing from ListParts after Part 2 upload');
      } else {
        if (afterP1.Size !== p1Buf.length) {
          problems.push(`Part 1 Size mismatch after Part 2: expected ${p1Buf.length}, got ${afterP1.Size}`);
        }
        if (p1Etag && normalizeEtag(afterP1.ETag) !== normalizeEtag(p1Etag)) {
          problems.push(`Part 1 ETag mismatch after Part 2: PUT=${p1Etag}, ListParts=${afterP1.ETag}`);
        }
      }
      if (!afterP2) {
        problems.push('Part 2 missing from ListParts after Part 2 upload');
      } else {
        if (afterP2.Size !== p2Buf.length) {
          problems.push(`Part 2 Size mismatch after upload: expected ${p2Buf.length}, got ${afterP2.Size}`);
        }
        if (p2Etag && normalizeEtag(afterP2.ETag) !== normalizeEtag(p2Etag)) {
          problems.push(`Part 2 ETag mismatch after upload: PUT=${p2Etag}, ListParts=${afterP2.ETag}`);
        }
      }

      if (problems.length > 0) {
        record('4', 'Resume Reconciliation (ListParts) + Valid Part 2', false, problems.join('; '));
      } else {
        record('4', 'Resume Reconciliation (ListParts) + Valid Part 2', true, `Parts 1 & 2 reconciled (P1=${afterP1.Size}B, P2=${afterP2.Size}B)`);
      }
    } catch (err) {
      record('4', 'Resume Reconciliation (ListParts) + Valid Part 2', false, sanitizeError(err));
    }

    // Check 5: Complete Multipart + HeadObject Size Verification
    try {
      if (!p1Etag || !p2Etag) {
        record('5', 'Complete Multipart + HeadObject', false, 'Missing Part 1 or Part 2 ETag from previous checks');
      } else {
        await completeMultipartUpload({
          key,
          uploadId,
          parts: [
            { PartNumber: 1, ETag: p1Etag },
            { PartNumber: 2, ETag: p2Etag },
          ],
        });
        completed = true;

        const expectedSize = p1Buf.length + p2Buf.length;
        const head = await headObject({ key });

        if (head.contentLength !== expectedSize) {
          record('5', 'Complete Multipart + HeadObject', false, `Size mismatch: expected ${expectedSize}, got ${head.contentLength}`);
        } else {
          record('5', 'Complete Multipart + HeadObject', true, `contentLength=${head.contentLength} bytes, contentType=${head.contentType || '<none>'}`);
        }
      }
    } catch (err) {
      record('5', 'Complete Multipart + HeadObject', false, sanitizeError(err));
    }

    // Check 6: Signed Download + SHA-256 & Attachment Verification
    try {
      downloadUrl = await getDownloadUrl({ key, filename: 'verify-test.bin' });

      if (!completed) {
        record('6', 'Signed Download + SHA-256 & Attachment', false, 'Object was not completed in Check 5');
      } else {
        const dlRes = await fetch(downloadUrl, {
          headers: { Origin: clientOrigin },
        });

        const disposition = dlRes.headers.get('content-disposition') || '';
        if (!dlRes.ok) {
          const bodyText = await dlRes.text();
          record('6', 'Signed Download + SHA-256 & Attachment', false, `HTTP ${dlRes.status} (${extractXmlErrorSummary(bodyText)})`);
        } else {
          const downloadedBuf = Buffer.from(await dlRes.arrayBuffer());
          const expectedSha = sha256Hex(Buffer.concat([p1Buf, p2Buf]));
          const actualSha = sha256Hex(downloadedBuf);

          console.log(`       Content-Disposition: ${disposition || '<none>'}`);
          console.log(`       Expected SHA-256:    ${expectedSha}`);
          console.log(`       Downloaded SHA-256:  ${actualSha}`);

          const problems = [];
          if (!/attachment/i.test(disposition) || !disposition.includes('verify-test.bin')) {
            problems.push(`unexpected Content-Disposition: ${disposition || '<none>'}`);
          }
          if (actualSha !== expectedSha) {
            problems.push(`SHA-256 mismatch (downloaded ${downloadedBuf.length} bytes)`);
          }

          if (problems.length > 0) {
            record('6', 'Signed Download + SHA-256 & Attachment', false, problems.join('; '));
          } else {
            record('6', 'Signed Download + SHA-256 & Attachment', true, `HTTP ${dlRes.status}, ${downloadedBuf.length} bytes, SHA-256 matched`);
          }
        }
      }
    } catch (err) {
      record('6', 'Signed Download + SHA-256 & Attachment', false, sanitizeError(err));
    }

    // Check 7: S3 CORS Preflight & ETag Exposure Check
    try {
      const problems = [];

      // Informational GetBucketCors lookup
      let corsRules = null;
      try {
        corsRules = await getBucketCors();
        console.log(`       GetBucketCors: ${corsRules.length} rule(s) returned`);
      } catch (err) {
        console.log(`       GetBucketCors (informational): unavailable (${sanitizeError(err)})`);
      }

      if (!p2Url) {
        problems.push('PUT presigned URL unavailable for OPTIONS preflight');
      } else {
        const putPreflight = await fetch(p2Url, {
          method: 'OPTIONS',
          headers: {
            Origin: clientOrigin,
            'Access-Control-Request-Method': 'PUT',
            'Access-Control-Request-Headers': 'content-md5, content-type',
          },
        });
        await putPreflight.arrayBuffer();

        const putAllowOrigin = putPreflight.headers.get('access-control-allow-origin') || '';
        const putAllowMethods = parseHeaderList(putPreflight.headers.get('access-control-allow-methods') || '');
        const putAllowHeaders = parseHeaderList(putPreflight.headers.get('access-control-allow-headers') || '');

        console.log(`       PUT OPTIONS HTTP ${putPreflight.status}: allow-origin="${putAllowOrigin || '<none>'}", allow-methods="${putAllowMethods.join(', ') || '<none>'}", allow-headers="${putAllowHeaders.join(', ') || '<none>'}"`);

        if (!putPreflight.ok) {
          problems.push(`PUT preflight returned non-2xx HTTP ${putPreflight.status}`);
        }
        if (!singleOriginMatches(putAllowOrigin, clientOrigin)) {
          problems.push(`PUT preflight missing/mismatched access-control-allow-origin (got "${putAllowOrigin || '<none>'}", expected "${clientOrigin}" or "*")`);
        }
        if (!tokenListIncludes(putAllowMethods, 'PUT')) {
          problems.push(`PUT preflight access-control-allow-methods missing PUT (got "${putAllowMethods.join(', ') || '<none>'}")`);
        }
        if (!tokenListIncludes(putAllowHeaders, 'content-md5')) {
          problems.push(`PUT preflight access-control-allow-headers missing content-md5 (got "${putAllowHeaders.join(', ') || '<none>'}")`);
        }
        if (!tokenListIncludes(putAllowHeaders, 'content-type')) {
          problems.push(`PUT preflight access-control-allow-headers missing content-type (got "${putAllowHeaders.join(', ') || '<none>'}")`);
        }
      }

      if (!downloadUrl) {
        problems.push('GET presigned URL unavailable for OPTIONS preflight');
      } else {
        const getPreflight = await fetch(downloadUrl, {
          method: 'OPTIONS',
          headers: {
            Origin: clientOrigin,
            'Access-Control-Request-Method': 'GET',
          },
        });
        await getPreflight.arrayBuffer();

        const getAllowOrigin = getPreflight.headers.get('access-control-allow-origin') || '';
        const getAllowMethods = parseHeaderList(getPreflight.headers.get('access-control-allow-methods') || '');

        console.log(`       GET OPTIONS HTTP ${getPreflight.status}: allow-origin="${getAllowOrigin || '<none>'}", allow-methods="${getAllowMethods.join(', ') || '<none>'}"`);

        if (!getPreflight.ok) {
          problems.push(`GET preflight returned non-2xx HTTP ${getPreflight.status}`);
        }
        if (!singleOriginMatches(getAllowOrigin, clientOrigin)) {
          problems.push(`GET preflight missing/mismatched access-control-allow-origin (got "${getAllowOrigin || '<none>'}", expected "${clientOrigin}" or "*")`);
        }
        if (!tokenListIncludes(getAllowMethods, 'GET')) {
          problems.push(`GET preflight access-control-allow-methods missing GET (got "${getAllowMethods.join(', ') || '<none>'}")`);
        }
      }

      const exposedViaHeader = tokenListIncludes(putExposeHeaders, 'etag');
      const exposedViaCorsRule = Array.isArray(corsRules) && corsRules.some((rule) => {
        const ruleOrigins = (rule.AllowedOrigins || []).map((o) => String(o).trim().toLowerCase());
        const ruleMethods = (rule.AllowedMethods || []).map((m) => String(m).trim().toLowerCase());
        const ruleExpose = (rule.ExposeHeaders || []).map((h) => String(h).trim().toLowerCase());
        return originMatches(ruleOrigins, clientOrigin) && tokenListIncludes(ruleMethods, 'put') && tokenListIncludes(ruleExpose, 'etag');
      });

      if (!exposedViaHeader && !exposedViaCorsRule) {
        problems.push(`ETag not exposed (PUT access-control-expose-headers="${putExposeHeaders.join(', ') || '<none>'}" and no matching GetBucketCors ExposeHeaders rule with ETag)`);
      } else if (!exposedViaHeader && exposedViaCorsRule) {
        console.warn('       WARNING: ETag was found in GetBucketCors ExposeHeaders, NOT in the live PUT response access-control-expose-headers header. Browser JS relies on the live PUT response header to read ETag.');
      }

      if (problems.length > 0) {
        record('7', 'S3 CORS Preflight & ETag Exposure', false, problems.join('; '));
      } else {
        const source = exposedViaHeader
          ? 'PUT response header'
          : 'GetBucketCors rule (WARNING: missing on live PUT response header)';
        record('7', 'S3 CORS Preflight & ETag Exposure', true, `PUT/GET preflight OK; ETag exposed via ${source}`);
      }
    } catch (err) {
      record('7', 'S3 CORS Preflight & ETag Exposure', false, sanitizeError(err));
    }
  } finally {
    console.log('');
    if (completed) {
      try {
        await deleteObject({ key });
        console.log(`Cleanup: deleted temp object (${key})`);
      } catch (err) {
        console.warn(`Cleanup WARNING: failed to delete temp object (${key}): ${sanitizeError(err)}`);
      }
    } else if (uploadId) {
      try {
        await abortMultipartUpload({ key, uploadId });
        console.log(`Cleanup: aborted incomplete multipart upload (${key})`);
      } catch (err) {
        console.warn(`Cleanup WARNING: failed to abort multipart upload (${key}): ${sanitizeError(err)}`);
      }
    } else {
      console.log('Cleanup: no remote object or multipart upload to remove');
    }
  }
}

await main();

console.log('');
console.log('=== Verification Summary ===');
for (const r of results) {
  console.log(`  ${r.id.padEnd(2)} | ${r.passed ? 'PASS' : 'FAIL'} | ${r.label}${r.detail ? ` — ${r.detail}` : ''}`);
}

const expectedChecks = ['1', '2', '3a', '3b', '4', '5', '6', '7'];
const allPassed = expectedChecks.every((id) => results.some((r) => r.id === id && r.passed));

console.log('');
if (allPassed) {
  console.log(`Result: ALL ${expectedChecks.length} checks PASSED.`);
  process.exit(0);
} else {
  const passedCount = results.filter((r) => r.passed).length;
  console.log(`Result: FAILED (${passedCount}/${expectedChecks.length} checks passed).`);
  process.exit(1);
}
