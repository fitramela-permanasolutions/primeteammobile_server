import { Router } from 'express';
import authRoutes from './authRoutes.js';
import attendanceRoutes from './attendanceRoutes.js';
import projectRoutes from './projectRoutes.js';
import taskRoutes from './taskRoutes.js';
import notificationRoutes from './notificationRoutes.js';
import fileRoutes from './fileRoutes.js';
import settingsRoutes from './settingsRoutes.js';
import googleWorkspaceRoutes from './googleWorkspaceRoutes.js';
import workspaceRoutes from './workspaceRoutes.js';
import messageRoutes from './messageRoutes.js';
import iddAdminRoutes from './iddAdminRoutes.js';
import clientRoutes from './clientRoutes.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/attendance', attendanceRoutes);
router.use('/projects', projectRoutes);
router.use('/tasks', taskRoutes);
router.use('/notifications', notificationRoutes);
router.use('/files', fileRoutes);
router.use('/settings', settingsRoutes);
router.use('/google', googleWorkspaceRoutes);
router.use('/workspace', workspaceRoutes);
router.use('/messages', messageRoutes);
router.use('/idd', iddAdminRoutes);
router.use('/clients', clientRoutes);

export default router;
