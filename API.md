# ITLC — API Reference (Detailed)

Base URL: backend root. Local dev default `http://localhost:5000`; Vercel serverless routes everything to `server.js`.

Global middleware: CORS (`origin: '*'`, methods GET/POST/PUT/DELETE/OPTIONS), JSON body limit 50mb (base64 images), no auth/token middleware on any route.

Error convention: most routes return `{ error: "message" }` with 4xx/5xx; REST-style routes (auth/groups/events/onam) use a shared Express error handler via `next(err)`, honoring `err.statusCode` (default 500).

---

## 1. Auth — `/api/auth`

### POST /api/auth/member-login
Login with phone + 4-digit PIN. No token issued.

Request:
```json
{ "phoneNumber": "+919876543210", "pin": "1234" }
```
Responses:
- 200 success: `{ "success": true, "message": "Login successful", "member": { ...member row minus login_pin } }`
- 200 PIN not set yet: `{ "success": false, "needsPinSetup": true, "member": {...}, "message": "No PIN has been created yet. Please set up your PIN." }`
- 404: member not found / not approved
- 401: invalid PIN
- 400: missing phoneNumber or pin

### POST /api/auth/forgot-pin
Request:
```json
{ "phoneNumber": "+919876543210" }
```
Behavior: finds approved member by phone, generates 6-digit temp code, stores with 15-min expiry (`reset_pin`, `reset_pin_expires_at`), emails via Mailtrap if `MAILTRAP_TOKEN` set (else logs to console in dev).

Response 200:
```json
{ "success": true, "message": "PIN reset code sent to your email", "emailSent": true, "maskedEmail": "jo***@example.com" }
```
Errors: 404 member not found/not approved, 400 no email on file.

### POST /api/auth/reset-pin
Request:
```json
{ "phoneNumber": "+919876543210", "resetCode": "123456", "newPin": "4321" }
```
Validation: `newPin` must be exactly 4 digits; `resetCode` must match stored value and not be expired.

Response 200: `{ "success": true, "message": "PIN has been reset successfully. You can now log in with your new PIN." }`
Errors: 400 (missing fields / invalid PIN format / wrong or expired code), 404 member not found.

### Legacy duplicate mounts
`POST /api/functions/forgot-pin`, `POST /api/functions/reset-pin` — same handlers as above, kept for backward compatibility with older frontend builds.

---

## 2. Groups — `/api/groups`

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/` | — | 200: array of group rows |
| POST | `/` | `{ "name": "string (required)", "description": "string?", "color": "#hex? default #4f46e5" }` | 201: created group |
| GET | `/:id` | — | 200: group row; 404 if not found |
| PUT | `/:id` | `{ "name"?, "description"?, "color"? }` (partial; falls back to existing values) | 200: updated group; 404 if not found |
| DELETE | `/:id` | — | 200: `{ "success": true, "message": "Group deleted successfully" }`; 404 if not found |
| GET | `/:id/members` | — | 200: array of member rows in group |
| POST | `/:id/members` | `{ "memberIds": ["id1","id2",...] }` (required, non-empty array) | 200: `{ "success": true, ...repositoryResult }` |
| DELETE | `/:id/members/:memberId` | — | 200: `{ "success": true, "message": "Member removed from group" }` |
| GET | `/:id/available-members` | query: `search?`, `chapter?` | 200: array of members not yet in the group, filtered by search/chapter |

Errors common to all: 400 missing/invalid id or body field, 404 group not found.

---

## 3. Events (invite) — `/api/events`

### POST /api/events/send-event-invites
Request:
```json
{
  "eventId": "uuid",
  "chapter": "optional chapter filter",
  "targetEmail": "optional specific email",
  "targetPhone": "optional specific phone",
  "groupId": "optional group filter"
}
```
Behavior: looks up event, resolves target members via `memberRepository.findMembersForInvite`, emails each an HTML invite (Accept/Decline links to `${APP_URL}/event-registration/{eventId}?member={memberId}&action=accept|decline`) via Mailtrap if configured, else logs to console.

Response 200: `{ "success": true, "message": "Successfully processed N invitations", "count": N }`
Errors: 404 event not found, 400 no members match invite criteria.

Legacy duplicate: `POST /api/functions/send-event-invites` (implemented inline in server.js with the same shape, queries `events` table directly).

---

## 4. Onam Registration — `/api/onam-registration`

### POST /api/onam-registration/verify-member-phone
Request: `{ "phone": "9876543210" }`
Response 200 (found & approved):
```json
{ "success": true, "verified": true, "member": { "id": "...", "full_name": "...", "email": "...", "phone_number": "...", "company": "", "designation": "" } }
```
Response 200 (not found): `{ "success": false, "verified": false, "message": "Not registered mobile no, try another" }`
Error: 400 if `phone` missing.

### POST /api/onam-registration/cleanup-test-registrations
No body. Deletes rows from `event_registrations` where `id LIKE 'ONAM-%'`.
Response: `{ "success": true, "deletedCount": N }`

---

## 5. Tour Registrations

### POST /api/tour-registrations
Upserts (one row per member — unique on `member_id`) a tour registration with per-room pricing.

Request:
```json
{
  "memberId": "uuid (required)",
  "response": "accepted | declined (required)",
  "participantName": "string (required)",
  "participantPhone": "string (required)",
  "rooms": [
    {
      "sharingType": "single | double | triple | four",
      "adultCount": 1,
      "childrenWithBed": 0,
      "childrenWithoutBed": 0,
      "childrenBelowFive": 0
    }
  ],
  "specialRequirements": "string?",
  "paymentId": "razorpay payment id — required if response=accepted"
}
```

Validation rules:
- `response` must be `accepted` or `declined`.
- If `accepted`: `rooms` must be a non-empty array, max `MAX_ROOM_COUNT = 20` rooms.
- Per room: `sharingType` must be one of the configured types; `adultCount` must be ≥1 and within that type's max; child counts must be whole numbers 0–20.
- Computed total must be > 0.
- `paymentId` required when accepted (else 402).
- `memberId` must reference an existing row in `members` (else 404).

Pricing table (`ROOM_SHARING_TYPES`, per-adult rate):
| sharingType | max adults | rate/adult |
|---|---|---|
| single | 1 | ₹5500 |
| double | 2 | ₹3750 |
| triple | 3 | ₹3000 |
| four | 4 | ₹2900 |

Child rates: with-bed (age 6–12) ₹2200/child; without-bed ₹1800/child; below-5 free (counted but not charged).

Room total = `adults*rate + childrenWithBed*2200 + childrenWithoutBed*1800`. Registration `total_amount` = sum of all room totals.

Response 200: the saved `tour_registrations` row (includes `rooms_json`, `payment_status` = `paid` if accepted / `not_required` if declined, `total_amount`).
Errors: 400 (validation), 402 (missing payment), 404 (member not found), 500 (db error).

---

## 6. Generic Data Endpoint — `/api/query`

Supabase-style generic CRUD proxy used by the frontend's custom client (`src/lib/supabase.js`). All calls hit MySQL dynamically — no per-table validation beyond what's described here. Tables/columns are auto-created if missing (see Architecture doc risk notes).

Common request shape:
```json
{
  "table": "members",
  "action": "select | insert | update | upsert | delete",
  "select": "* (optional, select only; special-cased string 'event:event_id' triggers a LEFT JOIN on events)",
  "filters": [ { "type": "eq|gte|lt|not|in|or", "column": "status", "value": "approved" } ],
  "order": { "column": "created_at", "ascending": false },
  "limit": 50,
  "range": { "from": 0, "to": 9 },
  "data": { ... } | [ {...}, {...} ],
  "single": false,
  "maybeSingle": false,
  "countOnly": false
}
```

### action: select
- Builds `SELECT * FROM table t` (or with LEFT JOIN on `events` if `select` contains `event:event_id`, shaping result's `event` sub-object).
- Filters silently skipped if the column doesn't exist on the table.
- Filter types: `eq` (or `IS NULL` if value null), `gte`, `lt`, `not` (`!=` or `IS NOT NULL`), `in` (array → `IN (...)`, empty array → no rows), `or` (comma-separated `col.op.val` list, `op` ∈ eq/ilike/like/is-null).
- `order`: applied only if column exists.
- `range` → `LIMIT/OFFSET`; `limit` alone → `LIMIT`.
- `countOnly: true` → returns a bare integer count (ignores limit/range).
- `single`/`maybeSingle` → returns first row object (or null) instead of array.
- Response: array of rows, single row object, or integer (countOnly).

### action: insert
- `data`: single object or array of objects.
- Auto-creates table (`id VARCHAR(191) PK, created_at DATETIME`) if missing.
- Auto-adds any missing column as `LONGTEXT NULL`.
- Special handling for `table: "members"`: validates/normalizes Indian phone numbers (`phone_number`, `personal_phone`, `professional_phone` → `+91XXXXXXXXXX`), lowercases/trims `email`, and blocks duplicate inserts (409) if an existing member matches phone or email.
- Generates `id` via uuid if not supplied.
- Base64 image fields (`profile_image`, `guest_profile_image`, `image`) are extracted and written to disk/cPanel, replaced with a URL.
- Response: inserted row(s) (array if input was array, else single object).
- Errors: 400 invalid Indian phone number; 409 duplicate member.

### action: update
- Primary key column: `setting_key` for `app_settings`, else `id`.
- `data`: object of fields to set. `filters` (eq-only) required — 400 if omitted.
- Same members-table phone/email normalization as insert (no dup check here).
- Missing columns auto-added.
- Response: array of updated rows (empty array if nothing matched or no fields to update).

### action: upsert
- `INSERT ... ON DUPLICATE KEY UPDATE` keyed on same pk rule as update.
- Same column auto-create + base64 image handling as insert.
- Response: upserted row(s).

### action: delete
- `filters` (eq-only) required — 400 if omitted.
- Response: `{ "success": true, "affectedRows": N }`.

### Timezone
Every connection sets `SET time_zone = '+05:30'` before querying; ISO datetime strings in input are reformatted to MySQL `'YYYY-MM-DD HH:MM:SS'` in that zone.

---

## 7. File Storage

### POST /api/storage/upload
Multipart form, field name `file` (multer, 10MB limit).
- If `CPANEL_UPLOAD_URL` env set: proxies file to that endpoint (folder inferred from fieldname: members/events/guests/uploads), returns `{ "path": "...", "publicUrl": "..." }` from cPanel response.
- Else (dev only): saves to local `backend/uploads/`, returns `{ "path": "uploads/<filename>", "publicUrl": "<APP_URL>/uploads/<filename>" }`.
- In serverless mode with no cPanel URL or cPanel failure: 500.

### GET /uploads/:filename
Serves file from local `uploads/` dir if present; else redirects to cPanel URL (`members` or `events` subfolder guessed from filename); else 404.

---

## 8. Maintenance / Debug

### GET /api/debug-images
Returns first 20 members' `profile_image` values plus a sample of files in the uploads directory. No auth — should be removed or protected before production exposure.

### POST /api/repair-images
Scans `uploads/` dir, matches filenames to member UUID prefixes, and backfills/repoints `members.profile_image` URLs. Returns `{ "success": true, "newlyMapped": N, "repointed": N, "totalFiles": N }`.

---

## 9. LinkedIn Integration

### GET /api/linkedin/login
Redirects to LinkedIn OAuth authorize URL (scope `openid profile w_member_social`). Returns a config-required HTML page if `LINKEDIN_CLIENT_ID` unset.

### GET /api/linkedin/callback
Exchanges `code` for access token, fetches `/v2/userinfo`, then returns an HTML page that `postMessage`s `{ type: 'LINKEDIN_LOGIN_SUCCESS', payload: { token, urn, name } }` to the opener window and closes itself.

### POST /api/linkedin/share
Request:
```json
{ "token": "linkedin access token", "urn": "urn:li:person:...", "text": "post caption", "image": "data:image/png;base64,..." }
```
Behavior: decodes base64 image, registers an upload asset via LinkedIn's Assets API, uploads the binary, then posts a UGC share. (Full share-post call continues past the explored section; registers asset → uploads binary → creates UGC post referencing `assetUrn`.)
Errors: 400 missing token/urn/image or bad base64; 500 on any LinkedIn API failure.

---

## 10. Known Gaps

- No auth/session middleware anywhere — every endpoint above is callable by anyone who can reach the backend URL.
- `/api/query` allows arbitrary table/column names from the client and will create schema on the fly; no table allowlist.
- `/api/debug-images` and `/api/repair-images` expose/mutate data with no guard — remove or gate behind admin check before going public.
