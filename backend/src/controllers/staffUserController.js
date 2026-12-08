import { staffRepository } from '../repositories/staffRepository.js';

export async function listStaffUsersHandler(req, res, next) {
  try {
    const users = await staffRepository.listAll();
    return res.status(200).json(users);
  } catch (err) {
    next(err);
  }
}

export async function createStaffUserHandler(req, res, next) {
  try {
    const { username, password, role, name } = req.body;
    if (!username || !password || !name) {
      return res.status(400).json({ error: 'username, password, and name are required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    const user = await staffRepository.create({ username: username.trim(), password, role: role || 'event_manager', name: name.trim() });
    return res.status(201).json(user);
  } catch (err) {
    next(err);
  }
}

export async function updateStaffUserHandler(req, res, next) {
  try {
    const { username, password, role, name } = req.body;
    if (password && password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    const user = await staffRepository.update(req.params.id, { username, password, role, name });
    return res.status(200).json(user);
  } catch (err) {
    next(err);
  }
}

export async function deleteStaffUserHandler(req, res, next) {
  try {
    if (req.staff && req.staff.staffId === req.params.id) {
      return res.status(400).json({ error: 'You cannot delete your own account while logged in' });
    }
    await staffRepository.remove(req.params.id);
    return res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
}
