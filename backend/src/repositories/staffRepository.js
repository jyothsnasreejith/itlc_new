import pool from '../config/db.js';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';

export const staffRepository = {
  async findByUsername(username) {
    const [rows] = await pool.query(
      'SELECT id, username, password_hash, role, name FROM staff_users WHERE username = ? LIMIT 1',
      [username]
    );
    return rows[0] || null;
  },

  async findById(id) {
    const [rows] = await pool.query(
      'SELECT id, username, role, name, created_at FROM staff_users WHERE id = ? LIMIT 1',
      [id]
    );
    return rows[0] || null;
  },

  async listAll() {
    const [rows] = await pool.query(
      'SELECT id, username, role, name, created_at FROM staff_users ORDER BY created_at ASC'
    );
    return rows;
  },

  async create({ username, password, role, name }) {
    const existing = await this.findByUsername(username);
    if (existing) {
      const err = new Error('Username already exists');
      err.statusCode = 409;
      throw err;
    }
    const id = uuidv4();
    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query(
      'INSERT INTO staff_users (id, username, password_hash, role, name) VALUES (?, ?, ?, ?, ?)',
      [id, username, passwordHash, role, name]
    );
    return this.findById(id);
  },

  async update(id, { username, password, role, name }) {
    const existing = await this.findById(id);
    if (!existing) {
      const err = new Error('Staff user not found');
      err.statusCode = 404;
      throw err;
    }
    const fields = [];
    const values = [];
    if (username) { fields.push('username = ?'); values.push(username); }
    if (role) { fields.push('role = ?'); values.push(role); }
    if (name) { fields.push('name = ?'); values.push(name); }
    if (password) {
      fields.push('password_hash = ?');
      values.push(await bcrypt.hash(password, 10));
    }
    if (fields.length === 0) return existing;
    await pool.query(`UPDATE staff_users SET ${fields.join(', ')} WHERE id = ?`, [...values, id]);
    return this.findById(id);
  },

  async remove(id) {
    const [result] = await pool.query('DELETE FROM staff_users WHERE id = ?', [id]);
    return result.affectedRows > 0;
  },

  async verifyPassword(username, password) {
    const staff = await this.findByUsername(username);
    if (!staff) return null;
    const matches = await bcrypt.compare(password, staff.password_hash);
    if (!matches) return null;
    const { password_hash, ...safe } = staff;
    return safe;
  }
};
