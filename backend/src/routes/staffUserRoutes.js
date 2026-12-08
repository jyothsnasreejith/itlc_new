import { Router } from 'express';
import {
  listStaffUsersHandler,
  createStaffUserHandler,
  updateStaffUserHandler,
  deleteStaffUserHandler
} from '../controllers/staffUserController.js';
import { requireStaffAuth } from '../middlewares/requireStaffAuth.js';

const router = Router();

// All staff-user management is admin-only.
router.use(requireStaffAuth(['admin']));

router.get('/', listStaffUsersHandler);
router.post('/', createStaffUserHandler);
router.put('/:id', updateStaffUserHandler);
router.delete('/:id', deleteStaffUserHandler);

export default router;
