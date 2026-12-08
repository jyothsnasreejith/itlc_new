# ITLC — Architecture Document

## 1. Overview

ITLC is a membership + event management platform for an organization (chapters, members, events, tours). Two independently deployed apps:

- **backend/** — Node.js/Express API, MySQL storage, deployed as a Vercel serverless function.
- **frontend/src/** — React 18 + Vite SPA, deployed separately to Vercel.

## 2. Tech Stack

### Backend
- Node.js (ESM), Express 4.19
- MySQL via `mysql2` connection pool
- File uploads: `multer`
- IDs: `uuid`
- CORS, dotenv
- No JWT/session auth — login is phone + 4-digit PIN checked directly against `members.login_pin`. No token issued; frontend holds the member object client-side after login.
- Deployment: Vercel serverless (`vercel.json` routes all paths to `server.js`). An `isServerless` flag switches upload storage between local disk and in-memory/cPanel-proxy.

### Frontend
- React 18, Vite, react-router-dom 6
- Tailwind CSS
- No global store (Redux/Zustand) — hooks-based local/service state
- html2canvas + jspdf — certificate/poster generation
- html5-qrcode + qrcode.react — event check-in QR flows
- tinymce — rich text editing

## 3. Core Architecture Pattern

The dominant data-access path is **not** per-resource REST. It's a generic, Supabase-style query endpoint:

- `POST /api/query` (backend/server.js, ~lines 610–1095) accepts table name + operation (select/insert/update/upsert/delete) with filters/order/range, and builds raw SQL dynamically. It will auto-create missing tables/columns on the fly.
- Frontend's `src/lib/supabase.js` is a hand-rolled client mimicking the Supabase JS SDK's chainable query syntax, translating all calls into requests against `/api/query`.
- `src/services/*` wrap this client per domain (auth, event, group, member, certificate, onamRegistration); `src/hooks/*` wrap the services for components.

Alongside this generic path, a small set of purpose-built REST routes exist, structured as controller → service → repository:

- `/api/auth` (authRoutes.js) — forgot-pin, reset-pin, member-login
- `/api/events` (eventRoutes.js) — send-event-invites
- `/api/groups` (groupRoutes.js) — full CRUD, group members, available members
- `/api/onam-registration` (onamRoutes.js) — phone verification, test-data cleanup
- Legacy duplicate mounts in server.js: `/api/functions/forgot-pin`, `/api/functions/reset-pin`, `/api/functions/send-event-invites`

Other endpoints defined directly in server.js (bypass `/api/query`):
- `POST /api/tour-registrations` — room-pricing logic (sharing tiers, child rates), Razorpay payment required when accepted
- `POST /api/storage/upload`, `GET /uploads/:filename` — file storage, env-dependent backend
- `GET /api/debug-images`, `POST /api/repair-images` — maintenance/debug tools
- `GET /api/linkedin/login`, `/callback`, `POST /api/linkedin/share` — OAuth + certificate sharing to LinkedIn
- Global Express error handler
- Startup task `repairProfileImages()` migrates base64-embedded images in DB rows to files

## 4. Data Layer

MySQL, defined in `backend/schema.sql` plus migrations in `backend/migrations/`. Key tables:

- `app_settings`, `app_counters` — global config/counters
- `members` — core profile, `login_pin`/`reset_pin`, `status` (pending/approved/rejected), unique phone
- `events` — title/date/location/fee/status/poster, `auto_share`
- `event_registrations` — FK event/member, supports guest registration, payment fields
- `tour_registrations` — FK member (1:1), room pricing (adult count, sharing basis, children tiers), evolved via migrations to add `children_included`, `payment_status`/`payment_id`, `rooms_json` (JSON, multi-room)
- `event_attendance` — check-in records
- `member_edit_history` — audit trail of profile field changes
- `event_counters` — per-event registration count cache
- `member_groups` + `group_members` — many-to-many, created at runtime (not in schema.sql) for targeted invites

## 5. Deployment

- Frontend and backend each have their own `vercel.json`, deployed independently.
- Backend env vars: `PORT`, `VERCEL`, `NODE_ENV`, `CPANEL_UPLOAD_URL`, `APP_URL`, `MAILTRAP_TOKEN`/`MAILTRAP_SENDER_EMAIL`/`MAILTRAP_SENDER_NAME`, `LINKEDIN_CLIENT_ID`/`LINKEDIN_CLIENT_SECRET`.
- Frontend env: `VITE_API_URL`.
- Image storage: local disk in dev; proxied to a cPanel upload endpoint in production (gravity-innovations.com). Legacy direct-Supabase references being phased out in favor of the custom `/api/query` layer.

## 6. Known Architectural Risks

- Dynamic SQL built from client-supplied table/filter names in `/api/query` — validate/allowlist table and column names server-side to avoid injection.
- PIN-based auth with no issued session token — relies on frontend to hold member identity; no server-side session expiry or revocation.
- Auto-creating tables/columns from client requests is convenient but removes schema control — a typo in a frontend call can silently create junk schema.
