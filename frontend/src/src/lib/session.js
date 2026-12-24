// Client-side session helpers. The backend is the real authority; these only
// detect a missing/expired token early so the UI sends the user back to login
// instead of failing writes with "Staff authentication required".

function decodeJwtPayload(token) {
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    return JSON.parse(atob(padded))
  } catch {
    return null
  }
}

export function getStoredUser() {
  try {
    return JSON.parse(localStorage.getItem('user') || 'null')
  } catch {
    return null
  }
}

// True when a stored token exists, is not expired and (optionally) is a staff token.
export function hasValidToken({ staff = false } = {}) {
  const token = localStorage.getItem('authToken')
  if (!token) return false
  const payload = decodeJwtPayload(token)
  if (!payload) return false
  if (payload.exp && payload.exp * 1000 <= Date.now()) return false
  if (staff && !payload.staffId) return false
  return true
}

export function isStaffRole(role) {
  return role === 'admin' || role === 'event_manager'
}

export function clearSession() {
  localStorage.removeItem('user')
  localStorage.removeItem('authToken')
}

// Returns the stored user, except a staff user whose staff token is missing or
// expired: that session is cleared and null returned, so they log in again.
export function getActiveUser() {
  const user = getStoredUser()
  if (!user) return null
  if (isStaffRole(user.role) && !hasValidToken({ staff: true })) {
    clearSession()
    return null
  }
  return user
}
