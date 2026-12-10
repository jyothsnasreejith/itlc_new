import jwt from 'jsonwebtoken';
import { memberRepository } from '../repositories/memberRepository.js';
import { staffRepository } from '../repositories/staffRepository.js';

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.warn('⚠️ JWT_SECRET is not set. Session tokens will not be issued; set JWT_SECRET in backend/.env.');
}

export function signMemberToken(memberId) {
  if (!JWT_SECRET) return null;
  return jwt.sign({ memberId }, JWT_SECRET, { expiresIn: '7d' });
}

export function verifyMemberToken(token) {
  if (!JWT_SECRET || !token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return decoded.memberId || null;
  } catch {
    return null;
  }
}

export function signStaffToken(staff) {
  if (!JWT_SECRET) return null;
  return jwt.sign({ staffId: staff.id, role: staff.role, username: staff.username }, JWT_SECRET, { expiresIn: '1d' });
}

// Returns { staffId, role, username } for a valid staff token, else null.
export function verifyStaffToken(token) {
  if (!JWT_SECRET || !token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded.staffId) return null;
    return { staffId: decoded.staffId, role: decoded.role, username: decoded.username };
  } catch {
    return null;
  }
}

export const authService = {
  async requestPinReset(phoneNumber) {
    if (!phoneNumber) {
      throw new Error('Phone number is required');
    }

    const member = await memberRepository.findApprovedByPhone(phoneNumber);
    if (!member) {
      const err = new Error('Member not found or not approved');
      err.statusCode = 404;
      throw err;
    }

    if (!member.email) {
      const err = new Error('No email address found for this member');
      err.statusCode = 400;
      throw err;
    }

    const tempPin = Math.floor(100000 + Math.random() * 900000).toString();
    const expiryTime = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    await memberRepository.updateResetPin(member.id, tempPin, expiryTime);

    const mailtrapToken = process.env.MAILTRAP_TOKEN;
    let emailSent = false;
    if (mailtrapToken) {
      const senderEmail = process.env.MAILTRAP_SENDER_EMAIL || 'noreply@yourdomain.com';
      const senderName = process.env.MAILTRAP_SENDER_NAME || 'ITLC Support Team';

      const emailPayload = {
        from: { email: senderEmail, name: senderName },
        to: [{ email: member.email, name: member.full_name }],
        subject: 'Your PIN Reset Code - ITLC Kerala',
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f5f5f5;">
            <div style="background-color: #ffffff; border-radius: 12px; padding: 40px; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);">
              <h2 style="color: #1a1a1a; border-bottom: 2px solid #e5e5e5; padding-bottom: 10px;">PIN Reset Code</h2>
              <p>Hello ${member.full_name},</p>
              <p>You have requested to reset your PIN. Here is your temporary reset code:</p>
              <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 20px; border-radius: 8px; text-align: center; font-size: 32px; font-weight: bold; letter-spacing: 4px; margin: 20px 0; font-family: monospace;">${tempPin}</div>
              <p style="background-color: #fff3cd; color: #856404; padding: 15px; border-radius: 6px;"><strong>Warning:</strong> This code will expire in 15 minutes.</p>
            </div>
          </div>
        `
      };

      const mailtrapResponse = await fetch('https://send.api.mailtrap.io/api/send', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${mailtrapToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(emailPayload)
      });
      if (!mailtrapResponse.ok) {
        const errorBody = await mailtrapResponse.text().catch(() => '');
        console.error(`Mailtrap send failed (${mailtrapResponse.status}):`, errorBody);
      } else {
        emailSent = true;
      }
    } else {
      console.log(`[DEV MODE] Forgot PIN request for ${member.email}. Temp PIN is: ${tempPin}`);
    }

    const maskedEmail = member.email ? member.email.replace(/(.{2})(.*)(@.*)/, '$1***$3') : '';

    return {
      success: true,
      message: 'PIN reset code sent to your email',
      emailSent,
      maskedEmail
    };
  },

  async resetPin({ phoneNumber, resetCode, newPin }) {
    if (!phoneNumber || !resetCode || !newPin) {
      const err = new Error('Phone number, reset code, and new PIN are required');
      err.statusCode = 400;
      throw err;
    }

    if (!/^\d{4}$/.test(newPin)) {
      const err = new Error('PIN must be exactly 4 digits');
      err.statusCode = 400;
      throw err;
    }

    const member = await memberRepository.findApprovedByPhone(phoneNumber);
    if (!member) {
      const err = new Error('Member not found or not approved');
      err.statusCode = 404;
      throw err;
    }

    const resetData = await memberRepository.findResetPinByMemberId(member.id);
    if (!resetData || !resetData.reset_pin) {
      const err = new Error('No PIN reset was requested for this member');
      err.statusCode = 400;
      throw err;
    }

    if (String(resetData.reset_pin).trim() !== String(resetCode).trim()) {
      const err = new Error('Invalid reset code. Please check your email.');
      err.statusCode = 400;
      throw err;
    }

    if (new Date() > new Date(resetData.reset_pin_expires_at)) {
      const err = new Error('Reset code has expired. Please request a new one.');
      err.statusCode = 400;
      throw err;
    }

    await memberRepository.updateLoginPin(member.id, newPin);

    return {
      success: true,
      message: 'PIN has been reset successfully. You can now log in with your new PIN.'
    };
  },

  async memberLogin({ phoneNumber, pin }) {
    if (!phoneNumber || !pin) {
      const err = new Error('Phone number and PIN are required');
      err.statusCode = 400;
      throw err;
    }

    const result = await memberRepository.verifyMemberLogin(phoneNumber, pin);
    if (!result.success) {
      if (result.reason === 'not_found') {
        const err = new Error('Member not found or membership not yet approved');
        err.statusCode = 404;
        throw err;
      }
      if (result.reason === 'no_pin_set') {
        return {
          success: false,
          needsPinSetup: true,
          member: result.member,
          message: 'No PIN has been created yet. Please set up your PIN.'
        };
      }
      const err = new Error('Invalid PIN. Please try again or use Forgot PIN.');
      err.statusCode = 401;
      throw err;
    }

    const m = { ...result.member };
    delete m.login_pin;

    return {
      success: true,
      message: 'Login successful',
      member: m,
      token: signMemberToken(m.id)
    };
  },

  async staffLogin({ username, password }) {
    if (!username || !password) {
      const err = new Error('Username and password are required');
      err.statusCode = 400;
      throw err;
    }
    const staff = await staffRepository.verifyPassword(username.trim(), password);
    if (!staff) {
      const err = new Error('Invalid username or password');
      err.statusCode = 401;
      throw err;
    }
    return {
      success: true,
      message: 'Login successful',
      staff,
      token: signStaffToken(staff)
    };
  }
};
