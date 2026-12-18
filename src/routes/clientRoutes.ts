import { Router } from 'express';
import { authMiddleware } from '../middlewares/authMiddleware.js';
import { clientController } from '../controllers/clientController.js';

const router = Router();
router.use(authMiddleware);

router.get('/', (req, res) => clientController.getClients(req, res));
router.get('/:id', (req, res) => clientController.getClientById(req, res));

export default router;
