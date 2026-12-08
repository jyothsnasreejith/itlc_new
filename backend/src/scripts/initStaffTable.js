import pool from '../config/db.js';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';

export async function initStaffTable() {
  try {
    const connection = await pool.getConnection();
    try {
      await connection.query(`
        CREATE TABLE IF NOT EXISTS staff_users (
          id VARCHAR(36) NOT NULL PRIMARY KEY,
          username VARCHAR(100) NOT NULL UNIQUE,
          password_hash VARCHAR(255) NOT NULL,
          role VARCHAR(50) NOT NULL DEFAULT 'event_manager',
          name VARCHAR(255) NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
      `);

      const [existing] = await connection.query('SELECT COUNT(*) as cnt FROM staff_users');
      if (existing[0].cnt === 0) {
        const adminHash = await bcrypt.hash('admin123', 10);
        const managerHash = await bcrypt.hash('manager123', 10);
        await connection.query(
          `INSERT INTO staff_users (id, username, password_hash, role, name) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)`,
          [
            uuidv4(), 'admin', adminHash, 'admin', 'Administrator',
            uuidv4(), 'manager', managerHash, 'event_manager', 'Event Manager'
          ]
        );
        console.log('⚡ Seeded default staff_users: admin/admin123, manager/manager123 — change these passwords immediately.');
      }
      console.log('✅ staff_users table ensured.');
    } finally {
      connection.release();
    }
  } catch (err) {
    console.error('❌ Error initializing staff_users table:', err.message);
  }
}

if (process.argv[1]?.endsWith('initStaffTable.js')) {
  initStaffTable().then(() => process.exit(0)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
