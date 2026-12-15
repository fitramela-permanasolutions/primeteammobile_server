import { Router } from 'express';
import { messageController } from '../controllers/messageController.js';
import { authMiddleware } from '../middlewares/authMiddleware.js';
import { upload, validateUploadSize } from '../middlewares/uploadMiddleware.js';

const router = Router();

router.use(authMiddleware);

router.get('/', (req, res) => messageController.getConversations(req, res));
router.get('/unread-count', (req, res) => messageController.getUnreadCount(req, res));
router.get('/recipients', (req, res) => messageController.getRecipients(req, res));
router.get('/online-users', (req, res) => messageController.getOnlineUsers(req, res));
router.post('/', upload.single('file'), validateUploadSize, (req, res) =>
  messageController.sendMessage(req, res)
);
router.get('/:threadId', (req, res) => messageController.getThreadMessages(req, res));
router.post('/:threadId/reply', upload.single('file'), validateUploadSize, (req, res) =>
  messageController.sendMessage(req, res)
);
router.patch('/:threadId/read', (req, res) => messageController.markThreadRead(req, res));

export default router;
