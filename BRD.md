# ITLC — Business Requirements Document (Detailed)

## 1. Purpose

ITLC platform manages organization membership, events, tours (incl. Onam special event), member engagement (certificates, groups, attendance), based on current implementation.

## 2. Stakeholders

- **Members** — self-register, maintain profile, register for events/tours, receive certificates, build groups membership.
- **Admins** — approve members, manage events/groups/tours, track attendance, manage certificate templates, user management, spin wheel.
- **Event Managers** — scoped admin role for event check-in/attendance dashboards.
- **Guests** — can register for events without a member account (no login needed).

Note: role distinction (Member vs Admin vs Event Manager) enforced only in frontend routing — no server-side role check on API calls. Business risk until backend RBAC added.

## 3. Business Domains

### 3.1 Membership Lifecycle
- **Registration**: public self-registration form → row created in `members` with `status = pending`.
- Duplicate guard: backend rejects (409) a new member insert if phone or email matches existing member — "verify your existing profile instead."
- Phone normalization: Indian numbers must be 10 digits starting 6-9; stored as `+91XXXXXXXXXX`. Invalid format rejected (400).
- **Approval**: admin reviews pending members, sets `approved` or `rejected`.
- **Login**: phone number + 4-digit PIN. No password, no session token — frontend just holds the returned member object.
  - If member has no PIN yet, login response signals `needsPinSetup` so frontend can route to PIN creation.
  - Wrong PIN → generic "Invalid PIN" error (401).
- **Forgot/Reset PIN**: 6-digit reset code emailed (Mailtrap), valid 15 minutes; reset requires exact match + new 4-digit PIN.
- **Profile management**: member can update own profile (public update link); admin can edit any profile. Every field change recorded in `member_edit_history` (old value, new value) for audit.
- **Digital Member ID Card**: generated client-side per approved member for display/download.

### 3.2 Event Management
- Admin creates/edits events: title, description, date, time, location, address, fee, max registrations, poster image, poster template/hotspot, LinkedIn description, `auto_share` flag, status.
- Registration: member or guest can register per event (`event_registrations`); guest path captures guest-specific fields (e.g. `guest_profile_image`) without requiring a member record.
- **Paid events**: Razorpay payment integrated at registration; registration row carries payment fields.
- **Capacity/reporting**: `event_counters` table caches per-event registration counts (avoids counting the full registrations table live).
- **Attendance**: two paths —
  - Self check-in via QR code scan (member-facing).
  - Admin/event-manager check-in via scanner or manual entry.
  - Recorded in `event_attendance`, linked to event + member + registration.
- **Invitations**: admin triggers targeted invite emails (`POST /api/events/send-event-invites`) filtered by chapter, specific email/phone, or group. Email contains Accept/Decline deep links back into the registration flow.
- **Certificates**: generated client-side (jspdf + html2canvas) from a template, downloadable as PDF; optional one-click share to LinkedIn (OAuth login + UGC post with certificate image) — gated by event's `auto_share` setting.
- **Poster generation**: event poster rendered with a configurable "hotspot" position (likely for overlaying a member's photo/name).

### 3.3 Groups
- Admin-managed named groups (`name`, `description`, `color`) used purely to target event invite emails.
- Full CRUD + membership management (add/remove members, list members in group, list members available to add — filterable by search text and chapter).
- Deleting a group requires no membership cleanup logic described beyond the group row itself (membership rows presumably cascade or are removed separately — verify in `groupRepository` if integrity matters).

### 3.4 Tour / Onam Registration
Distinct flow from general event registration — one registration row per member (unique on `member_id`), covering one or more independently-priced hotel rooms.

**Business rules (enforced server-side):**
- Member must verify their phone is a registered, approved member before registering (`/api/onam-registration/verify-member-phone`).
- Response must be `accepted` or `declined`. Participant name + phone always required.
- If `accepted`:
  - 1–20 rooms, each with a sharing type and occupant counts.
  - Sharing types and per-adult rate: **single** (max 1 adult, ₹5,500), **double** (max 2, ₹3,750), **triple** (max 3, ₹3,000), **four** (max 4, ₹2,900).
  - Each room: at least 1 adult, adult count capped by sharing type's max.
  - Children: "with bed" (age 6–12) ₹2,200/child, "without bed" ₹1,800/child, "below 5" counted but free.
  - Room total = adults×rate + with-bed children×2200 + without-bed children×1800. Registration total = sum across all rooms, must exceed ₹0.
  - Razorpay `paymentId` is mandatory before an "accepted" registration is saved (payment-first business rule — no "pay later" path).
- If `declined`: no rooms/payment required; `payment_status` recorded as `not_required`.
- Re-submitting (same member) upserts the existing row rather than creating a duplicate registration.
- Admin utility to purge test/seed registrations (`ONAM-%` id prefix) before go-live.

### 3.5 Admin Operations
- User/admin account management (separate from member accounts).
- Membership request review/approval queue.
- Certificate template management (create/edit templates used for PDF generation).
- Spin Wheel — live-event engagement feature with a fullscreen presentation mode (for prize draws / audience interaction at physical events).

## 3.6 Member Profile Fields (`members` table)

| Field | Type | Notes |
|---|---|---|
| id | VARCHAR(36) | PK, UUID |
| salutation | VARCHAR(50) | optional |
| full_name | VARCHAR(255) | required |
| phone_number | VARCHAR(50) | required, normalized to `+91XXXXXXXXXX`, login identifier |
| professional_phone | VARCHAR(50) | optional, normalized |
| personal_phone | VARCHAR(50) | optional, normalized |
| email | VARCHAR(255) | required, lowercased/trimmed |
| professional_email | VARCHAR(255) | optional |
| personal_email | VARCHAR(255) | optional |
| designation | VARCHAR(255) | optional |
| company | VARCHAR(255) | optional |
| industry_sector | VARCHAR(255) | optional |
| industry_type | VARCHAR(255) | optional |
| industry_category | VARCHAR(255) | optional |
| industry_sub_category | VARCHAR(255) | optional |
| country_of_work | VARCHAR(255) | optional |
| location | VARCHAR(255) | optional |
| itlc_chapter_name | VARCHAR(255) | chapter affiliation, used for invite/group filtering |
| years_of_experience | VARCHAR(50) | optional |
| date_of_birth | VARCHAR(50) | optional |
| area_of_expertise | VARCHAR(255) | optional |
| profile_image | LONGTEXT | base64 data URL (pre-processing) or public file URL after save |
| membership_tier | VARCHAR(50) | default `Standard` |
| status | VARCHAR(50) | `pending` / `approved` / `rejected`, default `pending` |
| login_pin | VARCHAR(4) | 4-digit login PIN, never returned by login API |
| reset_pin | VARCHAR(6) | temp PIN-reset code, 15-min expiry |
| reset_pin_expires_at | TIMESTAMP | expiry for reset_pin |
| created_at / updated_at | TIMESTAMP | audit timestamps |

Guest registrants (`event_registrations`) carry a mirrored but separate field set (`guest_name`, `guest_designation`, `guest_email`, `guest_phone`, `guest_salutation`, `guest_company`, `guest_industry_*`, `guest_country_of_work`, `guest_location`, `guest_years_of_experience`, `guest_date_of_birth`, `guest_area_of_expertise`, `guest_profile_image`) — so a non-member can register with comparable profile detail without a `members` row.

## 3.7 User Data Flows

### Registration → Approval → Login
1. User fills public registration form (frontend) → `POST /api/query` (`table: members, action: insert`).
2. Backend normalizes phone/email, checks duplicates (409 if match found), auto-generates `id`, saves row with `status = pending`.
3. Admin views pending members (`select` filtered `status=eq.pending`) in Dashboard/MembershipRequests page.
4. Admin approves/rejects → `update` action sets `status`.
5. Member logs in: `POST /api/auth/member-login` (phone+PIN) → backend verifies against `members.login_pin` → returns member object (sans PIN) → frontend stores in local state/localStorage, routes to MemberDashboard.
6. If no PIN set (`needsPinSetup: true`) → frontend routes to PIN-creation screen → `update` sets `login_pin`.
7. Forgot PIN: `POST /api/auth/forgot-pin` → temp code mailed → `POST /api/auth/reset-pin` → `login_pin` overwritten.

### Profile Update
1. Member or admin edits profile fields (PublicProfileUpdate / Dashboard).
2. Frontend diffs changed fields, calls `update` on `members`.
3. Each changed field also inserted into `member_edit_history` (field_name, old_value, new_value, changed_by, changed_at) — separate `insert` call per changed field.
4. If `profile_image` is a new base64 capture, backend intercepts it during insert/update, writes to disk/cPanel, stores returned URL instead of raw base64.

### Event Registration (Member or Guest)
1. Member/guest opens event page → `select` on `events` by id.
2. Fills registration form → `insert` into `event_registrations` (`registration_type: member|non_member`, guest_* fields if non-member).
3. If event has a fee: Razorpay checkout runs client-side; on success, `payment_id`/`payment_status` fields set via `update` on the registration row.
4. `event_counters.registration_count` incremented (via insert/update or recompute) for capacity display.
5. Confirmation page (EventRegistrationConfirmation) shown; registration row drives certificate eligibility later.

### Event Invitation
1. Admin selects event + target (chapter / group / specific contact) in CreateNewEvent/EditEvent admin UI.
2. `POST /api/events/send-event-invites` → backend resolves member list → emails via Mailtrap with Accept/Decline deep links (`/event-registration/{eventId}?member={memberId}&action=accept|decline`).
3. Member clicks link → lands on UnifiedEventRegistration pre-filled with action, completing registration flow above.

### Event Attendance / Check-in
1. Self check-in: member scans event QR (EventSelfCheckIn) → app resolves registration → `insert` into `event_attendance` (`check_in_method: self_checkin`).
2. Admin check-in: event manager scans attendee QR or searches manually (EventAttendanceScanner/Attendance) → `insert` into `event_attendance` (`check_in_method: admin_checkin`).
3. Attendance feeds certificate eligibility and reporting dashboards.

### Certificate Generation & Share
1. Member/admin opens certificate view for an attended event → template + member/event data rendered client-side (html2canvas → image, jspdf → PDF).
2. Optional LinkedIn share: `GET /api/linkedin/login` → OAuth → `GET /api/linkedin/callback` returns token/urn to opener window via `postMessage` → `POST /api/linkedin/share` posts the certificate image as a UGC share, gated by event's `auto_share` flag.

### Tour / Onam Registration
1. Member enters phone → `POST /api/onam-registration/verify-member-phone` confirms approved membership and returns prefill data (name, email, company, designation).
2. Member fills room/occupant details, response (accepted/declined).
3. If accepted: frontend computes a preview total (mirrors backend `ROOM_SHARING_TYPES`/child-rate tables), runs Razorpay checkout, obtains `paymentId`.
4. `POST /api/tour-registrations` with rooms[] + paymentId → backend re-validates and re-prices every room server-side (never trusts client total), upserts `tour_registrations` keyed on `member_id`.
5. Response row returned and shown as confirmation; resubmission overwrites rather than duplicating.

### Groups → Targeted Invite
1. Admin creates group (`POST /api/groups`), adds members (`POST /api/groups/:id/members`, from `available-members` search by chapter/name).
2. Group used as `groupId` filter in the Event Invitation flow above — backend resolves member list through group membership instead of chapter/contact.

## 4. Functional Requirements

| ID | Requirement |
|---|---|
| FR-1 | Member can self-register; registration blocked (409) if phone or email already belongs to an existing member. |
| FR-2 | New member record starts `pending`; cannot log in until admin sets `approved`. |
| FR-3 | Member logs in with phone + 4-digit PIN; system detects and flags accounts with no PIN set yet so frontend can prompt setup. |
| FR-4 | Member can request a PIN reset; reset code expires after 15 minutes and is single-use (validated against stored value). |
| FR-5 | Admin can approve/reject pending members. |
| FR-6 | Admin can create/edit events with full metadata (fee, poster, schedule, capacity, LinkedIn auto-share toggle). |
| FR-7 | Member or guest can register for an event; paid events require successful Razorpay payment before the registration is confirmed. |
| FR-8 | Admin can send targeted event invites by chapter, specific contact, or group, with accept/decline links. |
| FR-9 | Event attendance can be recorded via self-service QR check-in or admin/event-manager scan/manual entry. |
| FR-10 | Member can generate and download a certificate for an attended event, and optionally post it to LinkedIn. |
| FR-11 | Admin can create/edit/delete member groups and manage group membership for invite targeting. |
| FR-12 | Member can verify phone and submit a tour (e.g. Onam) registration with 1–20 independently priced rooms; system computes and enforces per-room and total pricing rules server-side. |
| FR-13 | Tour registration requires a successful payment reference before an "accepted" response is persisted. |
| FR-14 | A member submitting a second tour registration updates (not duplicates) their existing one. |
| FR-15 | Every profile field edit (self or admin) is logged with before/after values. |
| FR-16 | Admin can manage certificate templates and run the spin wheel for live events. |

## 5. Non-Functional Requirements / Observations

- **Security**: no session/token auth layer on any endpoint; role separation (member/admin/event-manager) is frontend-only. Must not be relied on as a security boundary — add server-side auth before any public/untrusted deployment.
- **Data integrity**: `/api/query` generic endpoint auto-creates tables/columns from client payloads — convenient for iteration, risky for schema control and injection surface (table/column names are not allowlisted). Needs hardening before scale.
- **Performance**: event registration counts cached in `event_counters` to avoid full-table counts; tour pricing computed and validated entirely server-side (no trust of client-submitted totals).
- **Localization**: all DB timestamps normalized to IST (`+05:30`) at the connection level.
- **File storage**: dev uses local disk; production proxies uploads to an external cPanel host — introduces a network dependency for every image-bearing request in production.
- **Deployment**: frontend and backend deploy independently to Vercel; no shared build/release process found.

## 6. Out of Scope / Gaps Found in Codebase

- No formal RBAC enforced server-side.
- No automated test suite found.
- No rate-limiting on login/PIN-reset endpoints (brute-force risk against 4-digit PINs).
- Debug/maintenance endpoints (`/api/debug-images`, `/api/repair-images`) are unauthenticated and expose/mutate member data — must be removed or gated before production.
