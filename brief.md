Build brief: temporary-code file sharing app
Prepared for Yug Goyal · Updated 28 December 2026
Your role and the goal
You are building a complete, working web app for sharing files through temporary codes. A logged-in sender uploads a file of up to 500 MB and gets a code. A recipient enters that code on another device and downloads the file.
The deliverable is a GitHub repository with a README covering setup, technical decisions and edge cases. The owner must be able to explain every choice, so after each phase, summarise what you built and why in plain language.
Explain every step
This rule applies to every step in every phase, including commands, files, libraries and fixes. It matters as much as the code.
Before each step, explain in simple English:
1.  What you are about to do
2.  Why it is needed
3.  Why this way, and what other option you rejected
4.  What could go wrong without it
After each step, explain:
1.  What changed, file by file
2.  What the important lines of code do
3.  How to test it, and what result to expect
Do one step at a time, then stop and wait for the owner to reply “next” or ask a question. Define each technical term the first time you use it. If something is still unclear, explain it again more slowly with a small example. When you fix an error, say what caused it before showing the fix.
Agent roles
• Orchestrator: plans, assigns one step at a time and explains it to the owner. Does not write code.
• Worker: the only agent that edits code.
• Reviewer: checks each step for bugs, security problems, leaked keys and missed edge cases. Never edits files.
Record progress in PROGRESS.md. Never ask the owner to paste keys or passwords, and never claim something was tested unless it was run.
Preserve the current UI theme
Before changing any UI, study the existing theme: colours, fonts, spacing, corner radius, shadows, components, layout, animations, icons, dark or light mode and mobile behaviour. Record it in UI_THEME.md with the files each style comes from, explain it to the owner in simple words, then wait for “next”.
• Do not redesign or restyle the app. Reuse existing components and styles.
• New screens must match, and real functionality must connect to the existing UI.
• Ask before adding a UI library or changing global styles.
• Explain any change needed for functionality, accessibility or mobile use before making it.
• The worker reads UI_THEME.md before UI edits, and the reviewer checks changes against it.
This section overrides other UI style guidance in this brief. If there is no existing UI yet, use Tailwind and shadcn/ui with a clean, minimal design.
Requirements
• User authentication (required for senders, not recipients)
• Upload with visible progress
• Recovery from interrupted uploads, without re-sending finished parts
• A unique, temporary sharing code per successful upload
• Download by code
• Sender can revoke access to shared files
• Transfer history
• Correct behaviour with simultaneous users, repeated requests, unreliable networks and unauthorised access, with file integrity preserved
Reference: Amazon S3 multipart upload overview
Stack
• Frontend: React with Vite, keeping the current UI theme and usable on phones
• Backend: Node.js with Express, serving the built frontend from the same origin
• Database: PostgreSQL (already set up)
• Storage: Backblaze B2 through its S3-compatible API with the AWS S3 SDK, in a private bucket. No payment method or paid storage. Never store uploaded files on the server disk or in PostgreSQL
• Hosting: plan for Render
File bytes go directly between the browser and Backblaze B2 using signed URLs. The server handles only permissions and metadata.
Data model
• users: id, email (unique), password_hash, created_at
• files: id, owner_id, name, size, mime_type, storage_key (random), upload_id, part_size, status, share_code (unique, nullable), expires_at, idempotency_key, created_at; unique on (owner_id, idempotency_key)
• parts: file_id, part_number, size, md5, etag (nullable); unique on (file_id, part_number)
• transfer_history: id, file_id, user_id (nullable), type, result, created_at
Status moves: uploading → completing → ready → revoked or expired. An upload can also end as cancelled or failed.
API
Method and path	Purpose
POST /api/auth/register, login, logout; GET /api/auth/me	Accounts and session check
POST /api/files/init	Start an upload (name, size, part hashes, expiry, idempotency key)
GET /api/files/:id	Status and which parts are done (for resume reconciliation)
POST /api/files/:id/part-url	Signed URL for one part
POST /api/files/:id/parts	Record a finished part and its ETag
POST /api/files/:id/complete	Finish and issue the code
POST /api/files/:id/abort	Cancel an in-progress upload
GET /api/files	Sender’s files
POST /api/files/:id/revoke	Revoke access
GET /api/history	Transfer history
GET /api/share/:code	File name and size
POST /api/share/:code/download	Signed download URL
Every route taking a file ID must check that it belongs to the logged-in user, and return 404 otherwise.
Upload and resume
1.  The browser reads the file in 8 MiB slices and computes each slice’s MD5 (for example with spark-md5). Never load the whole file into memory.
2.  The server checks the size (maximum 500 × 1024 × 1024 bytes) and the user’s quota, creates the multipart upload, and saves the file and part rows.
3.  For each part, the server signs an upload URL that fixes both Content-MD5 and Content-Length, so wrong or oversized data is rejected.
4.  The browser uploads 3 parts at a time with XMLHttpRequest, which reports progress. Retry up to 5 times with increasing, randomised delays. Request a new URL if one expires.
5.  Pause when offline and continue when back online.
6.  To resume after a refresh, the sender picks the unfinished upload and selects the file again. The browser recomputes the hashes and all must match the stored ones.
7.  The server compares its records with the storage service’s list of uploaded parts, then the browser sends only the missing ones.
8.  On completion, one conditional database update moves uploading to completing. The server completes the upload in Backblaze B2, checks the object’s size, generates the code and marks it ready.
Sharing and download
• Code: 8 characters from 23456789ABCDEFGHJKMNPQRSTUVWXYZ, generated with a cryptographically secure random function. Retry on a collision and never reuse a code.
• Expiry: 1 hour, 24 hours (default) or 7 days.
• Each download request checks status and expiry, then returns a signed URL valid for 5 minutes that downloads as an attachment.
• Invalid, expired and revoked codes all return the same message.
Security
• Hash passwords with Argon2 or bcrypt.
• Use session cookies marked HttpOnly, Secure and SameSite=Lax.
• Rate limit login and code lookups (start with 10 per minute per IP).
• Keep secrets in environment variables and commit only .env.example.
• Quota: 2 GB per user and under 10 GB in total. Reserve space when an upload starts, inside a transaction that prevents two uploads passing the check together.
• Run cleanup when the server starts as well as on a schedule, because a free server can sleep.
Edge cases that must work
Case	Expected behaviour
Start request sent twice	Same upload returned
Complete sent twice or at once	One completion and one code
Server crashes during completion	On retry, check whether the object exists and repair the status
Part uploaded but the reply is lost	Reconciliation finds it, so it is not re-sent
Different file chosen on resume	Rejected
Cancel while parts are still uploading	Upload aborted, late requests rejected
Upload abandoned for 24 hours	Scheduled job aborts it and frees the quota
File expired or revoked	Access blocked, scheduled job deletes the object
Empty file or over 500 MB	Rejected with a clear message
Storage checks before building uploads
Use a normal application key limited to the one bucket, not the master key. Test that Backblaze B2 supports browser multipart upload, resume, signed download and rejection of a wrong MD5. Set CORS rules for its S3-compatible API. If a test fails, stop and tell the owner.
• CORS must allow PUT and GET from the app’s origin, allow the Content-MD5 and Content-Type headers, and expose ETag.
• Set requestChecksumCalculation: "WHEN_REQUIRED" on the S3 client, because default SDK checksums can break signed URLs.
• Clean up incomplete multipart uploads with the scheduled job, and use a storage lifecycle rule too if supported.
Build phases
Finish and test each phase before the next.
1.  Project setup, database and authentication
2.  Multipart upload of one file, proving that a wrong MD5 is rejected
3.  Progress, retry and resume
4.  Sharing codes and download
5.  Revoke, expiry, cleanup, quota and history
6.  Failure tests, deployment and README
Definition of done
• A 500 MB file downloads with the same SHA-256 as the original.
• Turning off the network mid-upload, then reconnecting, finishes the upload.
• Refreshing mid-upload and reselecting the file sends only missing parts.
• Two users can upload at the same time.
• One user cannot read or change another user’s files.
• A revoked code stops working for new requests.
• A fresh clone runs by following the README.
Limitations to state in the README
• A download link already issued works until it expires, even after revocation.
• Direct downloads let the app record that a link was issued, not that the download finished.
• An interrupted download may need the code entered again once its link expires.
• Content is not scanned for malware.
Clarified decisions (28 December 2026)
• Structure & API: Keep the existing client/ + server/src/ layout, PostgreSQL schema, and /api/files/* route structure (plus GET /api/auth/me), adding GET /api/files/:id, POST /api/files/:id/revoke, and GET /api/history as needed.
• Upload size & quotas: Maximum file upload is 500 MiB (500 × 1024 × 1024 bytes). Quotas are 2 GiB per user and 9.0 GiB globally (~9.66 decimal GB, safely under Backblaze B2’s 10 GB free tier), counting files in uploading, completing, and ready states.
• Share-code errors: Invalid, expired, and revoked codes all return HTTP 404 with { "error": "Share code is invalid or no longer available" } on both GET /api/share/:code and POST /api/share/:code/download.
• Transfer history: Record upload (success, cancelled, failed), download (success), and revoke (success). GET /api/history returns the latest 50 events for files owned by the logged-in user (including anonymous downloads), displayed inside the existing DashboardPage UI using existing theme components.
• Cleanup & hosting: Run cleanup on server startup and every 15 minutes in-process (with an overlap guard), plus document a B2 bucket lifecycle rule. Keep Express ready to serve client/dist same-origin; defer Render deployment config (render.yaml) until later (UptimeRobot pings on /api/health).
• Workflow pacing: Use GSD (.planning/) with plan-by-plan pacing — execute one focused plan/task at a time using worker (code edits) and reviewer (read-only audit), document UI_THEME.md before any UI edit, give plain-English before/after explanations and test steps, and wait for "next" before advancing.