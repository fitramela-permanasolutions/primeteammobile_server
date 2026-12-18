import { Router } from 'express';
import { iddAdminController } from '../controllers/iddAdminController.js';
import { authMiddleware } from '../middlewares/authMiddleware.js';

const router = Router();

router.use(authMiddleware);

// Executive Dashboard & Riwayat Agenda & Keputusan
router.get('/executive-dashboard', (req, res) =>
  iddAdminController.getExecutiveDashboard(req, res)
);
router.get('/agenda-decisions', (req, res) =>
  iddAdminController.getAgendaDecisions(req, res)
);
router.post('/agenda-decisions', (req, res) =>
  iddAdminController.createAgendaDecision(req, res)
);
router.delete('/agenda-decisions/:id', (req, res) =>
  iddAdminController.deleteAgendaDecision(req, res)
);

// Task Progress Percentage (0 - 100%)
router.patch('/tasks/:id/progress', (req, res) =>
  iddAdminController.updateTaskProgress(req, res)
);

// User, Role & User-Role Management
router.get('/roles', (req, res) => iddAdminController.getRoles(req, res));
router.post('/roles', (req, res) => iddAdminController.createRole(req, res));
router.get('/users', (req, res) => iddAdminController.getUsers(req, res));
router.post('/users', (req, res) => iddAdminController.createUser(req, res));
router.put('/users/:id/role', (req, res) => iddAdminController.updateUserRole(req, res));

// Cross-Kabag Visibility Management
router.get('/kabag-visibility', (req, res) =>
  iddAdminController.getKabagVisibility(req, res)
);
router.post('/kabag-visibility', (req, res) =>
  iddAdminController.addKabagVisibility(req, res)
);
router.delete('/kabag-visibility/:id', (req, res) =>
  iddAdminController.removeKabagVisibility(req, res)
);

export default router;
