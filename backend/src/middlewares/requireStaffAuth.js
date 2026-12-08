import { verifyStaffToken } from '../services/authService.js';

// Accepts an optional list of allowed roles; defaults to any authenticated staff member.
export function requireStaffAuth(allowedRoles = null) {
  return (req, res, next) => {
    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const staff = verifyStaffToken(token);
    if (!staff) {
      return res.status(401).json({ error: 'Staff authentication required' });
    }
    if (allowedRoles && !allowedRoles.includes(staff.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    req.staff = staff;
    next();
  };
}
