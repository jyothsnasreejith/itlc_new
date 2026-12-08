import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  forgotPinHandler,
  resetPinHandler,
  memberLoginHandler,
  staffLoginHandler
} from '../controllers/authController.js';

const router = Router();

// Brute-force guard: a 4-digit PIN / login password has few combinations,
// so throttle attempts per IP instead of leaving these endpoints unlimited.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again in 15 minutes.' }
});

const resetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many PIN reset requests. Please try again in 15 minutes.' }
});

router.post('/forgot-pin', resetLimiter, forgotPinHandler);
router.post('/reset-pin', resetLimiter, resetPinHandler);
router.post('/member-login', loginLimiter, memberLoginHandler);
router.post('/staff-login', loginLimiter, staffLoginHandler);

export default router;
