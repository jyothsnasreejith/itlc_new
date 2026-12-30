import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import pool from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load env variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Check if running in a serverless environment (like Vercel) where the filesystem is read-only
const isServerless = process.env.VERCEL === '1' || process.env.NODE_ENV === 'production' || process.env.NOW_REGION !== undefined;

// Enable CORS
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'apikey']
}));

// Body parser limits increased to handle base64 image strings
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

import onamRoutes from './src/routes/onamRoutes.js';
import groupRoutes from './src/routes/groupRoutes.js';
import eventRoutes from './src/routes/eventRoutes.js';
import authRoutes from './src/routes/authRoutes.js';
import staffUserRoutes from './src/routes/staffUserRoutes.js';
import { forgotPinHandler, resetPinHandler } from './src/controllers/authController.js';
import { verifyMemberToken, verifyStaffToken } from './src/services/authService.js';
import { requireStaffAuth } from './src/middlewares/requireStaffAuth.js';
import { initGroupsTables } from './src/scripts/initGroupsTable.js';
import { initStaffTable } from './src/scripts/initStaffTable.js';

app.use('/api/onam-registration', onamRoutes);
app.use('/api/groups', requireStaffAuth(), groupRoutes);
app.use('/api/events', requireStaffAuth(), eventRoutes);
app.use('/api/staff-users', staffUserRoutes);
app.use('/api/auth', authRoutes);

const legacyResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many PIN reset requests. Please try again in 15 minutes.' }
});
app.post('/api/functions/forgot-pin', legacyResetLimiter, forgotPinHandler);
app.post('/api/functions/reset-pin', legacyResetLimiter, resetPinHandler);

// Tour registrations are kept in their own table, separate from event attendance.
// Each registration covers one or more independently-priced rooms.
// Per-room-type rates come from the tour_pricing table (editable by admins);
// only the max-adults-per-sharing-type caps are fixed here.
const MAX_MEMBERS_SHARING_ADULTS = 4;
const DEFAULT_PRICING = {
  single_rate: 6000, double_rate: 4500, triple_rate: 4500, four_rate: 8000,
  child_with_bed_rate: 2200, child_without_bed_rate: 1800
};
const MAX_ROOM_COUNT = 1;
const MAX_PER_ROOM_COUNT = 20;

// single_rate: single-occupancy flat rate. triple_rate: per-member sharing rate.
// four_rate: family-occupancy flat rate. double_rate is unused (kept for schema compatibility).
async function getTourPricing(audience) {
  const [rows] = await pool.query('SELECT * FROM tour_pricing WHERE audience = ? LIMIT 1', [audience]);
  const row = rows[0] || DEFAULT_PRICING;
  return {
    singleRate: Number(row.single_rate),
    sharingPerMemberRate: Number(row.triple_rate),
    familyRate: Number(row.four_rate),
    childWithBedRate: Number(row.child_with_bed_rate),
    childWithoutBedRate: Number(row.child_without_bed_rate)
  };
}

function toNonNegativeInt(value, fieldLabel, roomLabel) {
  if (value === undefined || value === null || value === '') return { error: `${roomLabel}: ${fieldLabel} is required.` };
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_PER_ROOM_COUNT) {
    return { error: `${roomLabel}: ${fieldLabel} must be a whole number between 0 and ${MAX_PER_ROOM_COUNT}.` };
  }
  return { value: n };
}

const OCCUPANT_TYPES = ['adult', 'child_with_bed', 'child_without_bed', 'child_below6'];
const MAX_OCCUPANT_NAME_LENGTH = 120;
const MAX_FAMILY_OCCUPANTS = 5;

function validateOccupants(room, index, expectedFirstName) {
  const roomLabel = `Room ${index + 1}`;
  const shareMode = ['single', 'shared'].includes(room.shareMode) ? room.shareMode : (room.shareMode === 'members' ? 'shared' : 'family');
  const occupants = room.occupants;
  if (!Array.isArray(occupants) || occupants.length === 0) {
    return { error: `${roomLabel}: at least one occupant is required.` };
  }
  if (occupants.length > MAX_PER_ROOM_COUNT) {
    return { error: `${roomLabel}: too many occupants.` };
  }
  if (shareMode === 'family' && occupants.length < 2) {
    return { error: `${roomLabel}: add at least one family member joining you.` };
  }
  if (shareMode === 'family' && occupants.length > MAX_FAMILY_OCCUPANTS) {
    return { error: `${roomLabel}: a maximum of ${MAX_FAMILY_OCCUPANTS} persons (including children) is allowed per room.` };
  }

  const counts = { adult: 0, child_with_bed: 0, child_without_bed: 0, child_below6: 0 };
  const cleanOccupants = [];
  for (let i = 0; i < occupants.length; i++) {
    const occupant = occupants[i];
    const occupantLabel = `${roomLabel}, occupant ${i + 1}`;
    if (!occupant || typeof occupant !== 'object') return { error: `${occupantLabel}: invalid details.` };
    const name = typeof occupant.name === 'string' ? occupant.name.trim() : '';
    if (!name || name.length > MAX_OCCUPANT_NAME_LENGTH) return { error: `${occupantLabel}: a valid name is required.` };
    const type = OCCUPANT_TYPES.includes(occupant.type) ? occupant.type : null;
    if (!type) return { error: `${occupantLabel}: select a valid occupant type.` };
    if (shareMode !== 'family' && type !== 'adult') return { error: `${occupantLabel}: only adults can share a room under this option.` };

    let mobileNumber = null;
    if (shareMode === 'shared' && i > 0 && typeof occupant.mobileNumber === 'string' && occupant.mobileNumber.replace(/\D/g, '').length >= 10) {
      mobileNumber = occupant.mobileNumber.replace(/\D/g, '').slice(-10);
    }

    if (i === 0) {
      if (expectedFirstName && name !== expectedFirstName.trim()) return { error: `${roomLabel}: the first occupant must be you.` };
      if (type !== 'adult') return { error: `${roomLabel}: the first occupant must be an adult.` };
    }

    counts[type] += 1;
    cleanOccupants.push({ name, type, ...(mobileNumber ? { mobileNumber } : {}) });
  }

  return { value: { shareMode, occupants: cleanOccupants, counts } };
}

function validateAndPriceRoom(room, index, expectedFirstName, pricing, isGuest) {
  const roomLabel = `Room ${index + 1}`;
  if (!room || typeof room !== 'object') return { error: `${roomLabel}: invalid room details.` };

  const occupantsResult = validateOccupants(room, index, expectedFirstName);
  if (occupantsResult.error) return { error: occupantsResult.error };
  const { shareMode, occupants, counts } = occupantsResult.value;
  if (isGuest && shareMode === 'shared') return { error: `${roomLabel}: shared stay is not available for guests.` };

  const adults = counts.adult;
  if (adults < 1) return { error: `${roomLabel}: at least 1 adult is required.` };
  if (shareMode === 'single' && adults > 1) return { error: `${roomLabel}: single occupancy allows only 1 adult.` };
  if (shareMode === 'shared' && adults > MAX_MEMBERS_SHARING_ADULTS) {
    return { error: `${roomLabel}: a maximum of ${MAX_MEMBERS_SHARING_ADULTS} adult(s) can share a room under this option.` };
  }

  const childrenWithBed = counts.child_with_bed;
  const childrenWithoutBed = counts.child_without_bed;
  const childrenBelowFive = counts.child_below6;

  const adultsAmount = shareMode === 'family' ? pricing.familyRate
    : shareMode === 'single' ? pricing.singleRate
    : adults * pricing.sharingPerMemberRate;
  const childrenWithBedAmount = childrenWithBed * pricing.childWithBedRate;
  const childrenWithoutBedAmount = childrenWithoutBed * pricing.childWithoutBedRate;
  const roomTotal = adultsAmount + childrenWithBedAmount + childrenWithoutBedAmount;

  return {
    value: {
      shareMode, occupants, adultCount: adults, childrenWithBed, childrenWithoutBed, childrenBelowFive,
      adultsAmount, childrenWithBedAmount, childrenWithoutBedAmount, roomTotal
    }
  };
}

app.post('/api/tour-registrations', async (req, res) => {
  const { memberId, isGuest, guestCompany, guestDesignation, guestItlcMemberName, response, participantName, participantPhone, rooms, specialRequirements, paymentSlipUrl } = req.body || {};

  const guest = isGuest === true;
  if (!guest && (!memberId || typeof memberId !== 'string')) {
    return res.status(400).json({ error: 'A valid member is required.' });
  }
  if (!['accepted', 'declined'].includes(response)) {
    return res.status(400).json({ error: 'A valid tour response (accepted or declined) is required.' });
  }
  if (!participantName || !participantName.trim() || !participantPhone || !participantPhone.trim()) {
    return res.status(400).json({ error: 'Participant name and mobile number are required.' });
  }

  if (guest) {
    if (!guestCompany || !guestCompany.trim()) return res.status(400).json({ error: 'Company is required.' });
    if (!guestDesignation || !guestDesignation.trim()) return res.status(400).json({ error: 'Designation is required.' });
    if (!guestItlcMemberName || !guestItlcMemberName.trim()) return res.status(400).json({ error: 'ITLC Member Name is required.' });
  }

  let pricedRooms = [];
  let totalAmount = 0;

  if (response === 'accepted') {
    if (!Array.isArray(rooms) || rooms.length === 0) {
      return res.status(400).json({ error: 'At least one room is required.' });
    }
    if (rooms.length > MAX_ROOM_COUNT) {
      return res.status(400).json({ error: `A maximum of ${MAX_ROOM_COUNT} rooms is allowed per registration.` });
    }
    const pricing = await getTourPricing(guest ? 'guest' : 'member');
    for (let i = 0; i < rooms.length; i++) {
      const result = validateAndPriceRoom(rooms[i], i, i === 0 ? participantName : undefined, pricing, guest);
      if (result.error) return res.status(400).json({ error: result.error });
      pricedRooms.push(result.value);
    }
    totalAmount = pricedRooms.reduce((sum, r) => sum + r.roomTotal, 0);
    if (totalAmount <= 0) {
      return res.status(400).json({ error: 'The payment amount must be greater than zero.' });
    }
    if (!paymentSlipUrl || typeof paymentSlipUrl !== 'string') {
      return res.status(400).json({ error: 'Upload a payment slip before submitting your registration.' });
    }

    for (let i = 0; i < pricedRooms.length; i++) {
      const room = pricedRooms[i];
      if (room.shareMode !== 'shared') continue;
      for (let j = 1; j < room.occupants.length; j++) {
        const occupant = room.occupants[j];
        if (!occupant.mobileNumber) continue;
        const [found] = await pool.query(
          'SELECT id FROM members WHERE phone_number LIKE ? OR professional_phone LIKE ? OR personal_phone LIKE ? LIMIT 1',
          [`%${occupant.mobileNumber}`, `%${occupant.mobileNumber}`, `%${occupant.mobileNumber}`]
        );
        if (!found.length) {
          return res.status(400).json({ error: `Room ${i + 1}, occupant ${j + 1}: no ITLC member was found with that mobile number.` });
        }
      }
    }
  }

  try {
    if (!guest) {
      const [members] = await pool.query('SELECT id FROM members WHERE id = ? LIMIT 1', [memberId]);
      if (!members.length) return res.status(404).json({ error: 'ITLC member not found.' });
    }

    const id = guest ? uuidv4() : undefined;
    const roomsJson = JSON.stringify(pricedRooms);
    const resolvedPaymentStatus = response !== 'accepted' ? 'not_required' : 'pending_verification';
    const slipUrl = response === 'accepted' ? paymentSlipUrl : null;

    if (guest) {
      await pool.query(
        `INSERT INTO tour_registrations
         (id, member_id, is_guest, guest_company, guest_designation, guest_itlc_member_name, response, participant_name, participant_phone, rooms_json, special_requirements, payment_status, payment_slip_url, total_amount)
         VALUES (?, NULL, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, guestCompany.trim(), guestDesignation.trim(), guestItlcMemberName.trim(), response, participantName.trim(), participantPhone.trim(), roomsJson, specialRequirements || null, resolvedPaymentStatus, slipUrl, totalAmount]
      );
      const [rows] = await pool.query('SELECT * FROM tour_registrations WHERE id = ? LIMIT 1', [id]);
      return res.status(200).json(rows[0]);
    }

    const memberRowId = uuidv4();
    await pool.query(
      `INSERT INTO tour_registrations
       (id, member_id, response, participant_name, participant_phone, rooms_json, special_requirements, payment_status, payment_slip_url, total_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE response = VALUES(response), participant_name = VALUES(participant_name), participant_phone = VALUES(participant_phone), rooms_json = VALUES(rooms_json), special_requirements = VALUES(special_requirements), payment_status = VALUES(payment_status), payment_slip_url = VALUES(payment_slip_url), total_amount = VALUES(total_amount), updated_at = CURRENT_TIMESTAMP`,
      [memberRowId, memberId, response, participantName.trim(), participantPhone.trim(), roomsJson, specialRequirements || null, resolvedPaymentStatus, slipUrl, totalAmount]
    );
    const [rows] = await pool.query('SELECT * FROM tour_registrations WHERE member_id = ? LIMIT 1', [memberId]);
    return res.status(200).json(rows[0]);
  } catch (err) {
    console.error('Tour registration save error:', err);
    return res.status(500).json({ error: 'Unable to save tour registration.' });
  }
});

app.patch('/api/tour-registrations/:id/payment-status', requireStaffAuth(['admin']), async (req, res) => {
  const { id } = req.params;
  const { paymentStatus } = req.body || {};
  if (!['paid', 'rejected', 'pending_verification'].includes(paymentStatus)) {
    return res.status(400).json({ error: 'paymentStatus must be paid, rejected or pending_verification.' });
  }
  try {
    const [result] = await pool.query('UPDATE tour_registrations SET payment_status = ? WHERE id = ?', [paymentStatus, id]);
    if (!result.affectedRows) return res.status(404).json({ error: 'Registration not found.' });
    const [rows] = await pool.query('SELECT * FROM tour_registrations WHERE id = ? LIMIT 1', [id]);
    return res.status(200).json(rows[0]);
  } catch (err) {
    console.error('Tour registration payment status update error:', err);
    return res.status(500).json({ error: 'Unable to update payment status.' });
  }
});

app.get('/api/tour-pricing', async (req, res) => {
  try {
    const [memberPricing, guestPricing] = await Promise.all([getTourPricing('member'), getTourPricing('guest')]);
    return res.status(200).json({ member: memberPricing, guest: guestPricing });
  } catch (err) {
    console.error('Tour pricing fetch error:', err);
    return res.status(500).json({ error: 'Unable to load tour pricing.' });
  }
});

function toPositiveRate(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return { error: `${label} must be a non-negative number.` };
  return { value: n };
}

app.put('/api/tour-pricing/:audience', requireStaffAuth(['admin']), async (req, res) => {
  const { audience } = req.params;
  if (!['member', 'guest'].includes(audience)) {
    return res.status(400).json({ error: 'Audience must be member or guest.' });
  }
  const fields = ['single_rate', 'triple_rate', 'four_rate', 'child_with_bed_rate', 'child_without_bed_rate'];
  const values = {};
  for (const field of fields) {
    const result = toPositiveRate(req.body?.[field], field);
    if (result.error) return res.status(400).json({ error: result.error });
    values[field] = result.value;
  }
  values.double_rate = values.triple_rate; // unused column, kept filled for schema compatibility
  try {
    await pool.query(
      `INSERT INTO tour_pricing (audience, single_rate, double_rate, triple_rate, four_rate, child_with_bed_rate, child_without_bed_rate)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE single_rate = VALUES(single_rate), double_rate = VALUES(double_rate), triple_rate = VALUES(triple_rate),
         four_rate = VALUES(four_rate), child_with_bed_rate = VALUES(child_with_bed_rate), child_without_bed_rate = VALUES(child_without_bed_rate)`,
      [audience, values.single_rate, values.double_rate, values.triple_rate, values.four_rate, values.child_with_bed_rate, values.child_without_bed_rate]
    );
    const pricing = await getTourPricing(audience);
    return res.status(200).json({ audience, ...pricing });
  } catch (err) {
    console.error('Tour pricing update error:', err);
    return res.status(500).json({ error: 'Unable to save tour pricing.' });
  }
});


// Ensure uploads folder exists (skip in serverless environments to prevent EROFS errors)
const uploadsDir = path.join(__dirname, 'uploads');
if (!isServerless && !fs.existsSync(uploadsDir)) {
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
  } catch (err) {
    console.error('Failed to create uploads directory:', err.message);
  }
}

// Serve uploaded files statically (checks local files first, redirects to cPanel if not found)
app.get('/uploads/:filename', (req, res) => {
  const { filename } = req.params;
  const localPath = path.join(uploadsDir, filename);
  if (fs.existsSync(localPath)) {
    return res.sendFile(localPath);
  }

  const cpanelUrl = process.env.CPANEL_UPLOAD_URL;
  if (cpanelUrl) {
    const filenameLower = filename.toLowerCase();
    let folder = 'members';
    if (filenameLower.includes('event')) {
      folder = 'events';
    }
    const cpanelBase = cpanelUrl.substring(0, cpanelUrl.lastIndexOf('/'));
    return res.redirect(`${cpanelBase}/${folder}/${filename}`);
  }

  return res.status(404).send('File not found');
});

// Helper to safely write base64 image data to a file and return the filename
function saveBase64ToFile(base64Str, idPrefix) {
  if (!base64Str) return null;
  const cleanStr = base64Str.trim();
  if (!cleanStr.startsWith('data:image/')) return null;

  const semiColonIndex = cleanStr.indexOf(';base64,');
  if (semiColonIndex === -1) return null;

  const mimeType = cleanStr.substring(5, semiColonIndex);
  const base64Data = cleanStr.substring(semiColonIndex + 8).replace(/\s/g, ''); // strip any spaces/newlines

  const extParts = mimeType.split('/');
  let ext = extParts[1] || 'png';
  if (ext.includes('+')) {
    ext = ext.split('+')[0];
  }
  if (ext === 'jpeg') ext = 'jpg';

  const filename = `${idPrefix}-${Date.now()}.${ext}`;
  const destPath = path.join(uploadsDir, filename);
  fs.writeFileSync(destPath, Buffer.from(base64Data, 'base64'));
  return filename;
}

// Asynchronous helper to save image (local in development, cPanel in production)
async function saveImage(base64Str, idPrefix, folder) {
  if (!base64Str) return null;
  const cleanStr = base64Str.trim();
  if (!cleanStr.startsWith('data:image/')) return null;

  const semiColonIndex = cleanStr.indexOf(';base64,');
  if (semiColonIndex === -1) return null;

  const mimeType = cleanStr.substring(5, semiColonIndex);
  const base64Data = cleanStr.substring(semiColonIndex + 8).replace(/\s/g, ''); // strip any spaces/newlines

  const extParts = mimeType.split('/');
  let ext = extParts[1] || 'png';
  if (ext.includes('+')) {
    ext = ext.split('+')[0];
  }
  if (ext === 'jpeg') ext = 'jpg';

  const filename = `${idPrefix}-${Date.now()}.${ext}`;

  const cpanelUploadUrl = process.env.CPANEL_UPLOAD_URL;

  if (cpanelUploadUrl) {
    try {
      console.log(`📤 Uploading base64 image ${filename} to cPanel...`);
      const response = await fetch(cpanelUploadUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          base64: cleanStr,
          filename: filename,
          folder: folder
        })
      });

      if (!response.ok) {
        throw new Error(`cPanel upload returned status ${response.status}: ${await response.text()}`);
      }

      const result = await response.json();
      if (result.success && result.url) {
        console.log(`✅ Uploaded to cPanel successfully: ${result.url}`);
        return result.url;
      } else {
        throw new Error(result.error || 'Unknown cPanel upload error');
      }
    } catch (err) {
      console.error('❌ Failed to upload base64 to cPanel:', err.message);
      if (isServerless) {
        return null;
      }
    }
  }

  // Fallback to local storage (development mode only, if cpanelUploadUrl is not set or failed)
  if (!isServerless) {
    console.log(`💾 Falling back to local storage for image ${filename}...`);
    const destPath = path.join(uploadsDir, filename);
    fs.writeFileSync(destPath, Buffer.from(base64Data, 'base64'));
    const appUrl = process.env.APP_URL || `http://localhost:${PORT || 5000}`;
    return `${appUrl}/uploads/${filename}`;
  }
}

// Intercept base64 fields in queries and replace them with local static or remote URLs
async function processBase64FieldsAsync(dataRow, idPrefix) {
  if (!dataRow || typeof dataRow !== 'object') return dataRow;
  const row = { ...dataRow };

  if (row.profile_image && typeof row.profile_image === 'string' && row.profile_image.startsWith('data:image/')) {
    const url = await saveImage(row.profile_image, idPrefix || 'member', 'members');
    if (url) {
      row.profile_image = url;
    }
  }
  if (row.guest_profile_image && typeof row.guest_profile_image === 'string' && row.guest_profile_image.startsWith('data:image/')) {
    const url = await saveImage(row.guest_profile_image, idPrefix || 'guest', 'guests');
    if (url) {
      row.guest_profile_image = url;
    }
  }
  if (row.image && typeof row.image === 'string' && row.image.startsWith('data:image/')) {
    const url = await saveImage(row.image, idPrefix || 'event', 'events');
    if (url) {
      row.image = url;
    }
  }

  return row;
}

// Multer Storage Configuration (Memory in serverless/cPanel mode, Disk in local development fallback)
const storage = (isServerless || process.env.CPANEL_UPLOAD_URL)
  ? multer.memoryStorage()
  : multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, uploadsDir);
    },
    filename: (req, file, cb) => {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const ext = path.extname(file.originalname);
      cb(null, file.fieldname + '-' + uniqueSuffix + ext);
    }
  });

const upload = multer({
  storage: storage,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

// 1. File Upload Endpoint (Mocks Supabase Storage)
app.post('/api/storage/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const cpanelUploadUrl = process.env.CPANEL_UPLOAD_URL;
    console.log('CPANEL_UPLOAD_URL raw:', JSON.stringify(cpanelUploadUrl), 'length:', cpanelUploadUrl?.length);

    if (cpanelUploadUrl) {
      try {
        // Generate a clean filename for cPanel
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(req.file.originalname);
        const filename = req.file.fieldname + '-' + uniqueSuffix + ext;

        console.log(`📤 Uploading file ${filename} to cPanel...`);
        const fileBuffer = req.file.buffer;
        const blob = new Blob([fileBuffer], { type: req.file.mimetype });
        const formData = new FormData();
        formData.append('file', blob, filename);

        let folder = 'uploads';
        const filenameLower = filename.toLowerCase();
        if (filenameLower.includes('member')) folder = 'members';
        else if (filenameLower.includes('event')) folder = 'events';
        else if (filenameLower.includes('guest')) folder = 'guests';
        formData.append('folder', folder);

        const response = await fetch(cpanelUploadUrl, {
          method: 'POST',
          body: formData
        });

        if (!response.ok) {
          throw new Error(`cPanel upload status ${response.status}: ${await response.text()}`);
        }

        const result = await response.json();
        if (result.success && result.url) {
          console.log(`✅ File uploaded to cPanel successfully: ${result.url}`);
          return res.status(200).json({
            path: result.path,
            publicUrl: result.url
          });
        } else {
          throw new Error(result.error || 'Unknown cPanel upload error');
        }
      } catch (err) {
        const causeCode = err.cause?.code || err.cause?.message || null;
        console.error('❌ Failed to upload file to cPanel:', err.message, 'cause:', causeCode, err.cause);
        if (isServerless) {
          return res.status(500).json({ error: 'cPanel upload failed: ' + err.message, cause: causeCode });
        }
      }
    }

    // Fallback to local storage (development mode)
    if (!isServerless && req.file && req.file.filename) {
      const appUrl = process.env.APP_URL || `http://localhost:${PORT}`;
      const fileUrl = `${appUrl}/uploads/${req.file.filename}`;

      return res.status(200).json({
        path: `uploads/${req.file.filename}`,
        publicUrl: fileUrl
      });
    }

    return res.status(500).json({ error: 'cPanel upload failed and local storage is not available in serverless mode.' });
  } catch (err) {
    console.error('Upload Error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Debug/repair-images maintenance endpoints removed: unauthenticated read/write
// of member profile_image data with no admin check (see security audit finding
// itlc-unauth-debug-repair-images-v1). Not referenced by the frontend.

// 2. Mock Edge Function: forgot-pin
app.post('/api/functions/forgot-pin', forgotPinHandler);


// 3. Mock Edge Function: send-event-invites
app.post('/api/functions/send-event-invites', requireStaffAuth(), async (req, res) => {
  try {
    const { eventId, chapter, targetEmail, targetPhone, groupId } = req.body;

    // Fetch event details
    const [events] = await pool.query('SELECT * FROM events WHERE id = ? LIMIT 1', [eventId]);
    if (events.length === 0) {
      return res.status(404).json({ success: false, message: 'Event not found' });
    }
    const event = events[0];

    // Build member query
    let members = [];
    if (groupId) {
      const [groupMembers] = await pool.query(`
        SELECT m.id, m.email, m.full_name, m.itlc_chapter_name 
        FROM members m
        INNER JOIN group_members gm ON m.id = gm.member_id
        WHERE gm.group_id = ? AND m.status = 'approved' AND m.email IS NOT NULL
      `, [groupId]);
      members = groupMembers;
    } else {
      let queryStr = 'SELECT id, email, full_name, itlc_chapter_name FROM members WHERE status = "approved" AND email IS NOT NULL';
      const params = [];

      if (targetEmail) {
        queryStr += ' AND email = ?';
        params.push(targetEmail);
      }

      if (targetPhone) {
        const cleanPhone = String(targetPhone).replace(/\D/g, '');
        queryStr += ' AND (phone_number = ? OR phone_number = ? OR phone_number = ?)';
        params.push(targetPhone, cleanPhone, `+91${cleanPhone}`);
      }

      if (chapter && chapter !== 'all') {
        queryStr += ' AND itlc_chapter_name = ?';
        params.push(chapter);
      }

      const [rows] = await pool.query(queryStr, params);
      members = rows;
    }

    if (members.length === 0) {
      return res.status(400).json({ success: false, message: 'No members found for invitation criteria' });
    }

    const mailtrapToken = process.env.MAILTRAP_TOKEN;
    const frontendUrl = process.env.APP_URL || 'http://localhost:5173';

    if (mailtrapToken) {
      const senderEmail = process.env.MAILTRAP_SENDER_EMAIL || 'noreply@yourdomain.com';
      const senderName = process.env.MAILTRAP_SENDER_NAME || 'ITLC Events Team';

      const emailPromises = members.map(async (member) => {
        const registrationUrl = `${frontendUrl}/event-registration/${event.id}?member=${member.id}`;

        const emailPayload = {
          from: { email: senderEmail, name: senderName },
          to: [{ email: member.email, name: member.full_name }],
          subject: `You're Invited: ${event.title}`,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f5f5f5;">
              <div style="background-color: #ffffff; border-radius: 12px; padding: 40px; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);">
                <div style="text-align: center; margin-bottom: 20px;">
                  <span style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 6px 16px; border-radius: 20px; font-size: 12px; font-weight: bold; text-transform: uppercase;">You're Invited</span>
                  <h1 style="color: #1a1a1a; margin-top: 10px;">Event Invitation</h1>
                </div>
                <p>Dear ${member.full_name},</p>
                <p>We are delighted to invite you to: <strong>${event.title}</strong></p>
                <div style="background-color: #f9fafb; border-radius: 8px; padding: 20px; margin: 20px 0;">
                  <p><strong>Date:</strong> ${event.date}</p>
                  <p><strong>Time:</strong> ${event.time || 'N/A'}</p>
                  <p><strong>Location:</strong> ${event.location || 'N/A'}</p>
                </div>
                <p style="text-align: center; margin: 30px 0;">
                  <a href="${registrationUrl}&action=accept" style="background: #10b981; color: white; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; margin-right: 10px;">✓ Accept Invitation</a>
                  <a href="${registrationUrl}&action=decline" style="background: #f3f4f6; color: #6b7280; border: 1px solid #e5e7eb; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold;">✗ Decline</a>
                </p>
              </div>
            </div>
          `
        };

        const response = await fetch('https://send.api.mailtrap.io/api/send', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${mailtrapToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(emailPayload)
        });

        if (!response.ok) {
          console.error(`Failed to send invite email to ${member.email}`);
        }
      });

      await Promise.all(emailPromises);
    } else {
      console.log(`[DEV MODE] Mailtrap not configured. Printing invites to console:`);
      members.forEach(m => {
        console.log(`- Invite for ${m.full_name} (${m.email}) to event: "${event.title}"`);
      });
    }

    return res.status(200).json({
      success: true,
      message: `Successfully processed ${members.length} invitations`,
      count: members.length
    });

  } catch (err) {
    console.error('Send event invites error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Allowlist of real tables this endpoint is permitted to touch.
const ALLOWED_TABLES = new Set([
  'members', 'events', 'event_registrations', 'tour_registrations',
  'event_attendance', 'member_edit_history', 'event_counters',
  'app_settings', 'app_counters', 'member_groups', 'group_members'
]);

// Only plain alphanumeric/underscore identifiers are ever allowed as SQL identifiers.
function isSafeIdentifier(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_]+$/.test(name);
}

// 4. Centralized Query Execution Endpoint (Translates Supabase JS query syntax to MySQL queries)
app.post('/api/query', async (req, res) => {
  const { table, action, select, filters, limit, order, range, data, onConflict, single, maybeSingle, countOnly } = req.body;

  if (!table) {
    return res.status(400).json({ error: 'Table is required' });
  }
  if (!isSafeIdentifier(table) || !ALLOWED_TABLES.has(table)) {
    return res.status(400).json({ error: 'Unknown or invalid table' });
  }
  if (filters && Array.isArray(filters)) {
    for (const filter of filters) {
      if (filter && filter.column !== undefined && !isSafeIdentifier(filter.column)) {
        return res.status(400).json({ error: 'Invalid filter column' });
      }
    }
  }
  if (order && order.column !== undefined && !isSafeIdentifier(order.column)) {
    return res.status(400).json({ error: 'Invalid order column' });
  }
  if (data !== undefined) {
    const dataRows = Array.isArray(data) ? data : [data];
    for (const row of dataRows) {
      if (row && typeof row === 'object') {
        for (const key of Object.keys(row)) {
          if (!isSafeIdentifier(key)) {
            return res.status(400).json({ error: `Invalid field name: ${key}` });
          }
        }
      }
    }
  }

  // Admin-only tables: events (create/edit, not registrations) and app_settings
  // (site config/logo) are only ever written from admin pages — require a valid
  // staff token for any write. Confirmed via frontend audit: no member-facing page
  // writes to either table.
  const ADMIN_ONLY_WRITE_TABLES = new Set(['events', 'app_settings']);
  if (ADMIN_ONLY_WRITE_TABLES.has(table) && (action === 'insert' || action === 'update' || action === 'delete' || action === 'upsert')) {
    const authHeader = req.headers['authorization'] || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const staff = verifyStaffToken(bearerToken);
    if (!staff) {
      return res.status(401).json({ error: 'Staff authentication required to modify this resource' });
    }
  }

  // event_registrations UPDATE: staff may update anything. Members also update their
  // own existing row when they accept/decline an invitation (EventRegistrationConfirmation),
  // so a non-staff caller is allowed only that narrow shape: one row targeted by id,
  // touching only status/payment fields, with status approved/rejected. If a member
  // token is presented, the row must belong to that member.
  if (table === 'event_registrations' && action === 'update') {
    const authHeader = req.headers['authorization'] || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const staff = verifyStaffToken(bearerToken);
    if (!staff) {
      const MEMBER_UPDATABLE_FIELDS = new Set(['status', 'payment_id', 'payment_amount', 'payment_status']);
      const row = data && typeof data === 'object' && !Array.isArray(data) ? data : null;
      const idFilter = Array.isArray(filters) && filters.length === 1 && filters[0]
        && filters[0].type === 'eq' && filters[0].column === 'id' && filters[0].value != null
        ? filters[0] : null;
      const fieldsOk = row && Object.keys(row).length > 0
        && Object.keys(row).every(k => MEMBER_UPDATABLE_FIELDS.has(k));
      const statusOk = !row || row.status === undefined || row.status === 'approved' || row.status === 'rejected';
      if (!idFilter || !fieldsOk || !statusOk) {
        return res.status(401).json({ error: 'Staff authentication required to modify this resource' });
      }
      if (bearerToken) {
        const callerMemberId = verifyMemberToken(bearerToken);
        if (!callerMemberId) {
          return res.status(401).json({ error: 'Invalid or expired session token' });
        }
        try {
          const [ownerRows] = await pool.query(
            'SELECT member_id FROM event_registrations WHERE id = ? LIMIT 1',
            [idFilter.value]
          );
          if (!ownerRows.length || String(ownerRows[0].member_id) !== String(callerMemberId)) {
            return res.status(403).json({ error: 'You can only modify your own registration' });
          }
        } catch (err) {
          console.error('Registration ownership check failed:', err);
          return res.status(500).json({ error: 'Unable to verify registration ownership' });
        }
      }
    }
  }

  // Ownership check: if a member session token is presented, a write to the members
  // table must target that member's own row, unless the caller is an authenticated
  // staff member (admin/event manager), who may act on any member row.
  // (No token at all => behavior unchanged from before, so legacy no-auth admin flows
  // keep working during migration; closes the specific case of a logged-in member
  // editing/deleting a *different* member's row.)
  if (table === 'members' && (action === 'update' || action === 'delete')) {
    const authHeader = req.headers['authorization'] || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (bearerToken) {
      const staff = verifyStaffToken(bearerToken);
      if (!staff) {
        const callerMemberId = verifyMemberToken(bearerToken);
        if (!callerMemberId) {
          return res.status(401).json({ error: 'Invalid or expired session token' });
        }
        const targetsOwnRow = Array.isArray(filters) && filters.some(
          f => f && f.type === 'eq' && f.column === 'id' && f.value === callerMemberId
        );
        if (!targetsOwnRow) {
          return res.status(403).json({ error: 'You can only modify your own member profile' });
        }
      }
    }
  }

  try {
    const connection = await pool.getConnection();
    try {
      await connection.query("SET time_zone = '+05:30'");
      let sql = '';
      const params = [];

      // Helper to format ISO datetime values to MySQL DATETIME compatible string ('YYYY-MM-DD HH:MM:SS')
      const formatMySQLValue = (val) => {
        if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/i.test(val)) {
          const d = new Date(val);
          if (!isNaN(d.getTime())) {
            return d.toLocaleString('sv-SE', { timeZone: '+05:30' }).replace('T', ' ');
          }
        }
        return val;
      };

      const sanitizeRowValues = (row) => {
        if (!row || typeof row !== 'object') return row;
        const cleaned = { ...row };
        for (const [k, v] of Object.entries(cleaned)) {
          cleaned[k] = formatMySQLValue(v);
        }
        return cleaned;
      };

      // Helper to auto-create missing columns in MySQL or remove invalid keys
      const ensureColumns = async (dataPayload) => {
        if (!dataPayload) return dataPayload;
        const isArray = Array.isArray(dataPayload);
        const rows = isArray ? dataPayload.map(r => ({ ...r })) : [{ ...dataPayload }];
        if (rows.length === 0) return dataPayload;

        try {
          const [colRows] = await connection.query(`SHOW COLUMNS FROM \`${table}\``);
          const existingColumns = new Set(colRows.map(r => r.Field));

          for (const row of rows) {
            if (!row || typeof row !== 'object') continue;
            for (const key of Object.keys(row)) {
              if (!existingColumns.has(key)) {
                try {
                  console.log(`⚡ Auto-adding missing column \`${key}\` to MySQL table \`${table}\`...`);
                  await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${key}\` LONGTEXT NULL`);
                  existingColumns.add(key);
                  console.log(`✅ Column \`${key}\` added successfully to \`${table}\`.`);
                } catch (alterErr) {
                  console.warn(`⚠️ Could not add column \`${key}\` to \`${table}\`:`, alterErr.message);
                  delete row[key];
                }
              }
            }
          }
        } catch (err) {
          console.error(`Error checking columns for table ${table}:`, err.message);
        }

        return isArray ? rows : rows[0];
      };

      // A. Build query for SELECT
      if (action === 'select') {
        const selectStr = select || '*';
        const hasEventJoin = selectStr.includes('event:event_id');

        if (hasEventJoin) {
          sql = `SELECT t.*, 
                 e.id as event__id, e.title as event__title, e.description as event__description,
                 e.date as event__date, e.time as event__time, e.location as event__location,
                 e.address as event__address, e.max_registrations as event__max_registrations,
                 e.fee as event__fee, e.auto_share as event__auto_share, e.status as event__status,
                 e.image as event__image, e.poster_template as event__poster_template,
                 e.poster_hotspot as event__poster_hotspot, e.linkedin_description as event__linkedin_description,
                 e.created_at as event__created_at, e.updated_at as event__updated_at
                 FROM \`${table}\` t
                 LEFT JOIN events e ON t.event_id = e.id`;
        } else {
          sql = `SELECT * FROM \`${table}\` t`;
        }

        // Fetch existing columns to prevent unknown column filter errors
        let existingColumns = null;
        try {
          const [colRows] = await connection.query(`SHOW COLUMNS FROM \`${table}\``);
          existingColumns = new Set(colRows.map(r => r.Field));
        } catch (e) { }

        // Apply filters
        const whereClauses = [];
        if (filters && Array.isArray(filters)) {
          for (const filter of filters) {
            if (existingColumns && filter.column && !existingColumns.has(filter.column)) {
              console.warn(`⚠️ Skipping filter for non-existent column \`${filter.column}\` in \`${table}\``);
              continue;
            }

            if (filter.type === 'eq') {
              if (filter.value === null || filter.value === 'null') {
                whereClauses.push(`t.\`${filter.column}\` IS NULL`);
              } else {
                whereClauses.push(`t.\`${filter.column}\` = ?`);
                params.push(formatMySQLValue(filter.value));
              }
            } else if (filter.type === 'gte') {
              whereClauses.push(`t.\`${filter.column}\` >= ?`);
              params.push(formatMySQLValue(filter.value));
            } else if (filter.type === 'lt') {
              whereClauses.push(`t.\`${filter.column}\` < ?`);
              params.push(formatMySQLValue(filter.value));
            } else if (filter.type === 'not') {
              // Handle "is null" negation
              if (filter.value === null || filter.value === 'null' || (typeof filter.value === 'string' && filter.value.toLowerCase() === 'is.null')) {
                whereClauses.push(`t.\`${filter.column}\` IS NOT NULL`);
              } else {
                whereClauses.push(`t.\`${filter.column}\` != ?`);
                params.push(formatMySQLValue(filter.value));
              }
            } else if (filter.type === 'in') {
              if (Array.isArray(filter.value) && filter.value.length > 0) {
                const placeholders = filter.value.map(() => '?').join(', ');
                whereClauses.push(`t.\`${filter.column}\` IN (${placeholders})`);
                params.push(...filter.value);
              } else {
                // Return empty if empty array
                whereClauses.push('1 = 0');
              }
            } else if (filter.type === 'or') {
              // Split on comma but NOT inside values — Supabase OR strings use:
              // "col.op.val,col.op.val" where val may contain dots (emails) or % (ilike)
              // We split on the pattern ",<col>." to avoid splitting values
              const rawParts = filter.value.split(/,(?=[a-zA-Z0-9_]+\.)/);
              const conditions = [];
              for (const part of rawParts) {
                // Match: columnName.operator.value  (value may contain dots/%)
                const match = part.match(/^([a-zA-Z0-9_]+)\.([a-zA-Z]+)\.(.+)$/);
                if (match) {
                  const [_, col, op, val] = match;
                  if (existingColumns && !existingColumns.has(col)) continue;
                  if (op === 'eq') {
                    conditions.push(`t.\`${col}\` = ?`);
                    params.push(val);
                  } else if (op === 'ilike' || op === 'like') {
                    conditions.push(`t.\`${col}\` LIKE ?`);
                    params.push(val);
                  } else if (op === 'is' && val === 'null') {
                    conditions.push(`t.\`${col}\` IS NULL`);
                  }
                }
              }
              if (conditions.length > 0) {
                whereClauses.push(`(${conditions.join(' OR ')})`);
              }
            }
          }
        }

        if (whereClauses.length > 0) {
          sql += ` WHERE ${whereClauses.join(' AND ')}`;
        }

        // Apply order
        if (order && (!existingColumns || existingColumns.has(order.column))) {
          const { column, ascending } = order;
          sql += ` ORDER BY t.\`${column}\` ${ascending ? 'ASC' : 'DESC'}`;
        }

        // Snapshot params before LIMIT/OFFSET is appended (used for COUNT queries)
        const filterParams = [...params];

        // Apply limit/range
        if (range) {
          const { from, to } = range;
          const limitCount = to - from + 1;
          sql += ` LIMIT ? OFFSET ?`;
          params.push(limitCount, from);
        } else if (limit) {
          sql += ` LIMIT ?`;
          params.push(limit);
        }

        const [rows] = await connection.query(sql, params);
        let resultData = rows;

        // Shape join objects if required
        if (hasEventJoin) {
          resultData = rows.map(row => {
            const newRow = { ...row };
            if (row.event__id) {
              newRow.event = {
                id: row.event__id,
                title: row.event__title,
                description: row.event__description,
                date: row.event__date,
                time: row.event__time,
                location: row.event__location,
                address: row.event__address,
                max_registrations: row.event__max_registrations,
                fee: row.event__fee,
                auto_share: row.event__auto_share,
                status: row.event__status,
                image: row.event__image,
                poster_template: row.event__poster_template,
                poster_hotspot: row.event__poster_hotspot,
                linkedin_description: row.event__linkedin_description,
                created_at: row.event__created_at,
                updated_at: row.event__updated_at
              };
            } else {
              newRow.event = null;
            }
            // Delete prefixes
            Object.keys(newRow).forEach(k => {
              if (k.startsWith('event__')) delete newRow[k];
            });
            return newRow;
          });
        }

        if (countOnly) {
          // Run a COUNT(*) with only filter conditions (no LIMIT)
          const whereStr = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
          const [countRows] = await connection.query(
            `SELECT COUNT(*) as cnt FROM \`${table}\` t${whereStr}`,
            filterParams
          );
          return res.status(200).json(countRows[0]?.cnt ?? 0);
        }

        if (single || maybeSingle) {
          return res.status(200).json(resultData[0] || null);
        }
        return res.status(200).json(resultData);
      }

      // B. Build query for INSERT
      else if (action === 'insert') {
        const rawInsertRows = Array.isArray(data) ? data : [data];

        // Auto-create table if missing
        try {
          await connection.query(`SELECT 1 FROM \`${table}\` LIMIT 1`);
        } catch (tableNotExistErr) {
          if (tableNotExistErr.code === 'ER_NO_SUCH_TABLE') {
            console.log(`⚡ Auto-creating missing MySQL table \`${table}\`...`);
            await connection.query(`
              CREATE TABLE IF NOT EXISTS \`${table}\` (
                \`id\` VARCHAR(191) NOT NULL PRIMARY KEY,
                \`created_at\` DATETIME DEFAULT CURRENT_TIMESTAMP
              ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
            `);
          }
        }

        const sanitizedData = await ensureColumns(rawInsertRows);
        const insertRows = Array.isArray(sanitizedData) ? sanitizedData : [sanitizedData];
        const insertedResults = [];

        // Duplicate prevention and phone normalization for members table
        if (table === 'members') {
          for (const rawRow of insertRows) {
            if (rawRow.phone_number) {
              const digits = String(rawRow.phone_number).replace(/\D/g, '');
              const isIndia = String(rawRow.phone_number).startsWith('+91') || digits.length === 10 || (digits.length === 12 && digits.startsWith('91'));
              if (isIndia) {
                const last10 = digits.slice(-10);
                if (last10.length !== 10 || !/^[6-9]\d{9}$/.test(last10)) {
                  return res.status(400).json({
                    error: `Invalid Indian phone number (${rawRow.phone_number}). Mobile numbers must be exactly 10 digits starting with 6, 7, 8, or 9.`
                  });
                }
                rawRow.phone_number = `+91${last10}`;
              }
            }

            if (rawRow.personal_phone) {
              const pDigits = String(rawRow.personal_phone).replace(/\D/g, '');
              if (pDigits.length >= 10) rawRow.personal_phone = `+91${pDigits.slice(-10)}`;
            }
            if (rawRow.professional_phone) {
              const proDigits = String(rawRow.professional_phone).replace(/\D/g, '');
              if (proDigits.length >= 10) rawRow.professional_phone = `+91${proDigits.slice(-10)}`;
            }
            if (rawRow.email) {
              rawRow.email = rawRow.email.trim().toLowerCase();
            }

            const clean10 = rawRow.phone_number ? String(rawRow.phone_number).replace(/\D/g, '').slice(-10) : '';
            const emailToCheck = rawRow.email ? rawRow.email.trim().toLowerCase() : '';

            if (clean10 || emailToCheck) {
              const [existingMembers] = await connection.query(`
                SELECT id, full_name, email, phone_number 
                FROM members 
                WHERE (phone_number LIKE ? OR personal_phone LIKE ? OR professional_phone LIKE ?)
                   OR (email IS NOT NULL AND email != '' AND LOWER(TRIM(email)) = ?)
                LIMIT 1
              `, [`%${clean10}%`, `%${clean10}%`, `%${clean10}%`, emailToCheck]);

              if (existingMembers && existingMembers.length > 0) {
                const existing = existingMembers[0];
                return res.status(409).json({
                  error: `A member profile already exists for "${existing.full_name}" with this phone number or email (${existing.phone_number || clean10}). Please verify your existing profile instead.`
                });
              }
            }
          }
        }

        for (const rawRow of insertRows) {
          let row = { ...rawRow };
          if (!row.id) {
            row.id = uuidv4();
          }
          row = await processBase64FieldsAsync(row, row.id);
          row = sanitizeRowValues(row);

          const columns = Object.keys(row).map(c => `\`${c}\``).join(', ');
          const placeholders = Object.keys(row).map(() => '?').join(', ');
          const values = Object.values(row);

          sql = `INSERT INTO \`${table}\` (${columns}) VALUES (${placeholders})`;
          try {
            await connection.query(sql, values);
          } catch (insertErr) {
            // DB unique constraint is the real source of truth for duplicates (closes the
            // race window the pre-check above cannot fully cover under concurrent requests).
            if (insertErr.code === 'ER_DUP_ENTRY' && table === 'members') {
              return res.status(409).json({
                error: 'A member profile already exists with this phone number or email. Please verify your existing profile instead.'
              });
            }
            throw insertErr;
          }

          // Retrieve inserted row to return
          const [inserted] = await connection.query(`SELECT * FROM \`${table}\` WHERE id = ? LIMIT 1`, [row.id]);
          if (inserted.length > 0) {
            insertedResults.push(inserted[0]);
          }
        }

        return res.status(200).json(Array.isArray(data) ? insertedResults : insertedResults[0] || null);
      }

      // C. Build query for UPDATE
      else if (action === 'update') {
        const pkColumn = table === 'app_settings' ? 'setting_key' : 'id';
        let updatedData = await processBase64FieldsAsync(data, table);
        updatedData = await ensureColumns(updatedData);
        updatedData = sanitizeRowValues(updatedData);

        if (table === 'members' && updatedData && typeof updatedData === 'object') {
          if (updatedData.phone_number) {
            const digits = String(updatedData.phone_number).replace(/\D/g, '');
            if (digits.length >= 10) updatedData.phone_number = `+91${digits.slice(-10)}`;
          }
          if (updatedData.personal_phone) {
            const digits = String(updatedData.personal_phone).replace(/\D/g, '');
            if (digits.length >= 10) updatedData.personal_phone = `+91${digits.slice(-10)}`;
          }
          if (updatedData.professional_phone) {
            const digits = String(updatedData.professional_phone).replace(/\D/g, '');
            if (digits.length >= 10) updatedData.professional_phone = `+91${digits.slice(-10)}`;
          }
          if (updatedData.email) {
            updatedData.email = updatedData.email.trim().toLowerCase();
          }
        }

        const updateKeys = Object.keys(updatedData).map(k => `\`${k}\` = ?`).join(', ');
        const updateValues = Object.values(updatedData);

        if (updateKeys.length === 0) {
          return res.status(200).json([]);
        }

        // Apply filters to find targets
        const whereClauses = [];
        const filterParams = [];

        if (filters && Array.isArray(filters)) {
          for (const filter of filters) {
            if (filter.type === 'eq') {
              whereClauses.push(`\`${filter.column}\` = ?`);
              filterParams.push(formatMySQLValue(filter.value));
            }
          }
        }

        if (whereClauses.length === 0) {
          return res.status(400).json({ error: 'Update requests must contain filter conditions' });
        }

        // Get matching record IDs before update to retrieve them afterward
        const selectSql = `SELECT \`${pkColumn}\` FROM \`${table}\` WHERE ${whereClauses.join(' AND ')}`;
        const [matchingRows] = await connection.query(selectSql, filterParams);

        if (matchingRows.length === 0) {
          return res.status(200).json([]);
        }

        const idsToUpdate = matchingRows.map(r => r[pkColumn]);

        sql = `UPDATE \`${table}\` SET ${updateKeys} WHERE \`${pkColumn}\` IN (${idsToUpdate.map(() => '?').join(', ')})`;
        await connection.query(sql, [...updateValues, ...idsToUpdate]);

        // Retrieve updated rows
        const [updatedRows] = await connection.query(`SELECT * FROM \`${table}\` WHERE \`${pkColumn}\` IN (${idsToUpdate.map(() => '?').join(', ')})`, idsToUpdate);
        return res.status(200).json(updatedRows);
      }

      // D. Build query for UPSERT
      else if (action === 'upsert') {
        const pkColumn = table === 'app_settings' ? 'setting_key' : 'id';
        const rawUpsertRows = Array.isArray(data) ? data : [data];
        const sanitizedData = await ensureColumns(rawUpsertRows);
        const upsertRows = Array.isArray(sanitizedData) ? sanitizedData : [sanitizedData];
        const upsertedResults = [];

        for (const rawRow of upsertRows) {
          let row = { ...rawRow };
          if (pkColumn === 'id' && !row.id) {
            row.id = uuidv4();
          }
          row = await processBase64FieldsAsync(row, row.id || row.setting_key);
          row = sanitizeRowValues(row);

          const columns = Object.keys(row).map(c => `\`${c}\``).join(', ');
          const placeholders = Object.keys(row).map(() => '?').join(', ');
          const values = Object.values(row);

          const updateClauses = Object.keys(row)
            .filter(k => k !== pkColumn)
            .map(k => `\`${k}\` = VALUES(\`${k}\`)`)
            .join(', ');

          sql = `INSERT INTO \`${table}\` (${columns}) VALUES (${placeholders})`;
          if (updateClauses) {
            sql += ` ON DUPLICATE KEY UPDATE ${updateClauses}`;
          }

          await connection.query(sql, [...values]);

          // Retrieve updated/inserted row
          const [resultRow] = await connection.query(`SELECT * FROM \`${table}\` WHERE \`${pkColumn}\` = ? LIMIT 1`, [row[pkColumn]]);
          if (resultRow.length > 0) {
            upsertedResults.push(resultRow[0]);
          }
        }

        return res.status(200).json(Array.isArray(data) ? upsertedResults : upsertedResults[0] || null);
      }

      // E. Build query for DELETE
      else if (action === 'delete') {
        const whereClauses = [];
        const deleteParams = [];

        if (filters && Array.isArray(filters)) {
          for (const filter of filters) {
            if (filter.type === 'eq') {
              whereClauses.push(`\`${filter.column}\` = ?`);
              deleteParams.push(filter.value);
            }
          }
        }

        if (whereClauses.length === 0) {
          return res.status(400).json({ error: 'Delete requests must contain filter conditions' });
        }

        sql = `DELETE FROM \`${table}\` WHERE ${whereClauses.join(' AND ')}`;
        const [result] = await connection.query(sql, deleteParams);

        return res.status(200).json({ success: true, affectedRows: result.affectedRows });
      }

      else {
        return res.status(400).json({ error: `Unsupported query action: ${action}` });
      }

    } finally {
      connection.release();
    }
  } catch (err) {
    console.error('Database Query Error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// --- LinkedIn Auth & Sharing Routes ---

app.get('/api/linkedin/login', (req, res) => {
  const clientId = process.env.LINKEDIN_CLIENT_ID || '';
  if (!clientId) {
    return res.status(400).send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Configuration Required</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; text-align: center; padding: 50px; background: #f8fafc; color: #334155; }
          .card { max-width: 500px; margin: 0 auto; background: white; padding: 30px; border-radius: 12px; box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1); border: 1px solid #e2e8f0; }
          h1 { color: #0a66c2; font-size: 22px; margin-bottom: 12px; }
          p { font-size: 14px; line-height: 1.6; color: #64748b; margin-bottom: 0; }
          code { background: #f1f5f9; padding: 3px 6px; border-radius: 4px; font-family: monospace; font-size: 13px; color: #0f172a; font-weight: bold; }
        </style>
      </head>
      <body>
        <div class="card">
          <h1>LinkedIn Configuration Required</h1>
          <p>Please define your <code>LINKEDIN_CLIENT_ID</code> and <code>LINKEDIN_CLIENT_SECRET</code> variables in the backend <code>.env</code> file, then restart your server to enable sharing.</p>
        </div>
      </body>
      </html>
    `);
  }
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  const redirectUri = `${proto}://${host}/api/linkedin/callback`;
  console.log('[LinkedIn Login] redirectUri =', redirectUri);
  const state = uuidv4();
  const scope = 'openid profile w_member_social';
  const authUrl = `https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&scope=${encodeURIComponent(scope)}`;
  res.redirect(authUrl);
});

app.get('/api/linkedin/callback', async (req, res) => {
  try {
    const { code } = req.query;
    if (!code) {
      return res.status(400).send('Missing authorization code');
    }

    const clientId = process.env.LINKEDIN_CLIENT_ID || '';
    const clientSecret = process.env.LINKEDIN_CLIENT_SECRET || '';
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
    const redirectUri = `${proto}://${host}/api/linkedin/callback`;

    // 1. Exchange authorization code for access token
    const tokenResponse = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
      })
    });

    if (!tokenResponse.ok) {
      throw new Error(`LinkedIn token exchange failed: ${await tokenResponse.text()}`);
    }

    const tokenData = await tokenResponse.json();

    // 2. Fetch profile userinfo (openid/profile scope) to get member URN and profile info
    const userResponse = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });

    if (!userResponse.ok) {
      throw new Error(`LinkedIn userinfo failed: ${await userResponse.text()}`);
    }

    const userData = await userResponse.json();
    const urn = `urn:li:person:${userData.sub}`;
    const name = userData.name || `${userData.given_name || ''} ${userData.family_name || ''}`.trim() || 'LinkedIn User';

    // 3. Render HTML that posts success message to parent window and closes itself
    const html = `
      <!DOCTYPE html>
      <html>
      <head><title>LinkedIn Authentication Success</title></head>
      <body>
        <p>Authentication successful! Closing window...</p>
        <script>
          window.opener.postMessage({
            type: 'LINKEDIN_LOGIN_SUCCESS',
            payload: {
              token: ${JSON.stringify(tokenData.access_token)},
              urn: ${JSON.stringify(urn)},
              name: ${JSON.stringify(name)}
            }
          }, ${JSON.stringify(process.env.APP_URL || 'http://localhost:5173')});
          window.close();
        </script>
      </body>
      </html>
    `;
    res.send(html);
  } catch (err) {
    console.error('LinkedIn Callback Error:', err.message);
    res.status(500).send(`Authentication failed: ${err.message}`);
  }
});

app.post('/api/linkedin/share', async (req, res) => {
  try {
    const { token, urn, text, image } = req.body;
    if (!token || !urn || !image) {
      return res.status(400).json({ error: 'Missing required parameters: token, urn, or image' });
    }

    // 1. Convert base64 image data to binary buffer
    const cleanStr = image.trim();
    if (!cleanStr.startsWith('data:image/')) {
      return res.status(400).json({ error: 'Invalid image format, must be base64 data URL' });
    }

    const semiColonIndex = cleanStr.indexOf(';base64,');
    if (semiColonIndex === -1) {
      return res.status(400).json({ error: 'Invalid base64 payload' });
    }
    const base64Data = cleanStr.substring(semiColonIndex + 8).replace(/\s/g, '');
    const imageBuffer = Buffer.from(base64Data, 'base64');

    // 2. Register upload on LinkedIn
    const registerResponse = await fetch('https://api.linkedin.com/v2/assets?action=registerUpload', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        registerUploadRequest: {
          recipes: ['urn:li:digitalmediaRecipe:feedshare-image'],
          owner: urn
        }
      })
    });

    if (!registerResponse.ok) {
      throw new Error(`LinkedIn registerUpload failed: ${await registerResponse.text()}`);
    }

    const registerData = await registerResponse.json();
    const uploadUrl = registerData.value.uploadMechanism['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'].uploadUrl;
    const assetUrn = registerData.value.asset;

    // 3. Upload image binary
    const uploadResponse = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${token}`
      },
      body: imageBuffer
    });

    if (!uploadResponse.ok) {
      throw new Error(`LinkedIn image binary upload failed: ${await uploadResponse.text()}`);
    }

    // 4. Create feed share post
    const postResponse = await fetch('https://api.linkedin.com/v2/ugcPosts', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        author: urn,
        lifecycleState: 'PUBLISHED',
        specificContent: {
          'com.linkedin.ugc.ShareContent': {
            shareCommentary: {
              text: text || 'I am proud to participate in this event!'
            },
            shareMediaCategory: 'IMAGE',
            media: [
              {
                status: 'READY',
                description: {
                  text: 'ITLC Certificate'
                },
                media: assetUrn,
                title: {
                  text: 'Certificate of Participation'
                }
              }
            ]
          }
        },
        visibility: {
          'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC'
        }
      })
    });

    if (!postResponse.ok) {
      throw new Error(`LinkedIn post share failed: ${await postResponse.text()}`);
    }

    const postData = await postResponse.json();
    return res.status(200).json({ success: true, post: postData });
  } catch (err) {
    console.error('LinkedIn Share Error:', err.message);
    return res.status(500).json({ error: err.message });
  }
});


// Global error handler
app.use((err, req, res, next) => {
  console.error('API Error:', err.message || err);
  const status = err.statusCode || err.status || 500;
  res.status(status).json({ error: err.message || 'Something went wrong!' });
});

// Auto-repair profile images on startup
async function repairProfileImages() {
  try {
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    const appUrl = process.env.APP_URL || `http://localhost:${PORT}`;
    const conn = await pool.getConnection();

    // 1. Repair Base64 Images stored directly in the DB
    let b64Saved = 0;

    // A. members table
    const [membersB64Rows] = await conn.query(
      `SELECT id, profile_image FROM members WHERE profile_image LIKE 'data:image/%'`
    );
    for (const row of membersB64Rows) {
      try {
        const filename = saveBase64ToFile(row.profile_image, row.id);
        if (filename) {
          const newUrl = `${appUrl}/uploads/${filename}`;
          await conn.query(`UPDATE members SET profile_image = ? WHERE id = ?`, [newUrl, row.id]);
          b64Saved++;
        }
      } catch (err) {
        console.error(`Failed to decode base64 for member ${row.id}:`, err.message);
      }
    }

    // B. event_registrations table
    const [regB64Rows] = await conn.query(
      `SELECT id, guest_profile_image FROM event_registrations WHERE guest_profile_image LIKE 'data:image/%'`
    );
    for (const row of regB64Rows) {
      try {
        const filename = saveBase64ToFile(row.guest_profile_image, row.id);
        if (filename) {
          const newUrl = `${appUrl}/uploads/${filename}`;
          await conn.query(`UPDATE event_registrations SET guest_profile_image = ? WHERE id = ?`, [newUrl, row.id]);
          b64Saved++;
        }
      } catch (err) {
        console.error(`Failed to decode base64 for event registration ${row.id}:`, err.message);
      }
    }

    // C. events table
    const [eventsB64Rows] = await conn.query(
      `SELECT id, image FROM events WHERE image LIKE 'data:image/%'`
    );
    for (const row of eventsB64Rows) {
      try {
        const filename = saveBase64ToFile(row.image, row.id);
        if (filename) {
          const newUrl = `${appUrl}/uploads/${filename}`;
          await conn.query(`UPDATE events SET image = ? WHERE id = ?`, [newUrl, row.id]);
          b64Saved++;
        }
      } catch (err) {
        console.error(`Failed to decode base64 for event ${row.id}:`, err.message);
      }
    }

    // 2. Map existing upload files to records who have no image
    const files = fs.readdirSync(uploadsDir);
    let mapped = 0;
    for (const file of files) {
      const possibleUuid = file.slice(0, 36);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(possibleUuid)) continue;

      const photoUrl = `${appUrl}/uploads/${file}`;

      // Update members
      const [mResult] = await conn.query(
        `UPDATE members SET profile_image = ? WHERE id = ? AND (profile_image IS NULL OR profile_image = '')`,
        [photoUrl, possibleUuid]
      );
      if (mResult.affectedRows > 0) {
        mapped++;
        continue;
      }

      // Update event registrations guest_profile_image
      const [rResult] = await conn.query(
        `UPDATE event_registrations SET guest_profile_image = ? WHERE id = ? AND (guest_profile_image IS NULL OR guest_profile_image = '')`,
        [photoUrl, possibleUuid]
      );
      if (rResult.affectedRows > 0) {
        mapped++;
        continue;
      }

      // Update events image
      const [eResult] = await conn.query(
        `UPDATE events SET image = ? WHERE id = ? AND (image IS NULL OR image = '')`,
        [photoUrl, possibleUuid]
      );
      if (eResult.affectedRows > 0) {
        mapped++;
      }
    }

    // 3. Fix port/url mismatches
    let fixed = 0;

    // A. members
    const [existingMembers] = await conn.query(
      `SELECT id, profile_image FROM members WHERE profile_image IS NOT NULL AND profile_image LIKE '%/uploads/%'`
    );
    for (const row of existingMembers) {
      const filename = row.profile_image.split('/uploads/').pop();
      if (files.includes(filename)) {
        const correctUrl = `${appUrl}/uploads/${filename}`;
        if (row.profile_image !== correctUrl) {
          await conn.query(`UPDATE members SET profile_image = ? WHERE id = ?`, [correctUrl, row.id]);
          fixed++;
        }
      }
    }

    // B. event_registrations
    const [existingRegs] = await conn.query(
      `SELECT id, guest_profile_image FROM event_registrations WHERE guest_profile_image IS NOT NULL AND guest_profile_image LIKE '%/uploads/%'`
    );
    for (const row of existingRegs) {
      const filename = row.guest_profile_image.split('/uploads/').pop();
      if (files.includes(filename)) {
        const correctUrl = `${appUrl}/uploads/${filename}`;
        if (row.guest_profile_image !== correctUrl) {
          await conn.query(`UPDATE event_registrations SET guest_profile_image = ? WHERE id = ?`, [correctUrl, row.id]);
          fixed++;
        }
      }
    }

    // C. events
    const [existingEvents] = await conn.query(
      `SELECT id, image FROM events WHERE image IS NOT NULL AND image LIKE '%/uploads/%'`
    );
    for (const row of existingEvents) {
      const filename = row.image.split('/uploads/').pop();
      if (files.includes(filename)) {
        const correctUrl = `${appUrl}/uploads/${filename}`;
        if (row.image !== correctUrl) {
          await conn.query(`UPDATE events SET image = ? WHERE id = ?`, [correctUrl, row.id]);
          fixed++;
        }
      }
    }

    // 4. Clean up invalid legacy Supabase URLs that couldn't be migrated/mapped
    let cleanedInvalid = 0;

    // A. members
    const [invalidMembers] = await conn.query(
      `SELECT id, profile_image FROM members WHERE profile_image LIKE '%supabase.co%'`
    );
    for (const row of invalidMembers) {
      await conn.query(`UPDATE members SET profile_image = NULL WHERE id = ?`, [row.id]);
      cleanedInvalid++;
    }

    // B. event_registrations
    const [invalidRegs] = await conn.query(
      `SELECT id, guest_profile_image FROM event_registrations WHERE guest_profile_image LIKE '%supabase.co%'`
    );
    for (const row of invalidRegs) {
      await conn.query(`UPDATE event_registrations SET guest_profile_image = NULL WHERE id = ?`, [row.id]);
      cleanedInvalid++;
    }

    // C. events
    const [invalidEvents] = await conn.query(
      `SELECT id, image FROM events WHERE image LIKE '%supabase.co%'`
    );
    for (const row of invalidEvents) {
      await conn.query(`UPDATE events SET image = NULL WHERE id = ?`, [row.id]);
      cleanedInvalid++;
    }

    conn.release();
    console.log(`🖼️ Profile image repair: ${b64Saved} base64 converted, ${mapped} newly mapped, ${fixed} URLs corrected, ${cleanedInvalid} legacy Supabase URLs cleaned.`);
  } catch (err) {
    console.error('⚠️ Profile image repair failed:', err.message);
  }
}

app.listen(PORT, async () => {
  console.log(`ITLC Backend Server running on port ${PORT}`);
  await initGroupsTables();
  await initStaffTable();
  if (!isServerless) {
    await repairProfileImages();
  } else {
    console.log('🚀 Serverless/Production mode: Skipping startup profile image repair scan.');
  }
});

