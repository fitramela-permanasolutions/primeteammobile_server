import { Response } from 'express';
import { AuthenticatedRequest } from '../types/index.js';
import { iddAdminService } from '../services/iddAdminService.js';
import { taskService } from '../services/taskService.js';
import { projectService } from '../services/projectService.js';
import { sendSuccess, sendError } from '../utils/response.js';
import {
  canManageAgendaDecisions,
  canManageUsersOrRoles,
  isAdminOrSuperAdmin,
  isKabidRole,
} from '../utils/rbac.js';

export class IddAdminController {
  async getExecutiveDashboard(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const data = await iddAdminService.getExecutiveDashboard(req.user!);
      sendSuccess(res, data, 'Executive dashboard retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat dashboard eksekutif', 500);
    }
  }

  async getAgendaDecisions(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const limit = Number(req.query.limit || 50);
      const clientId = req.query.client_id ? Number(req.query.client_id) : undefined;
      const list = await iddAdminService.getAgendaDecisions(limit, clientId);
      sendSuccess(res, list, 'Agenda decisions retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat riwayat agenda & keputusan', 500);
    }
  }

  async createAgendaDecision(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!canManageAgendaDecisions(req.user)) {
        sendError(res, 'Hanya Super Admin, Admin, atau Pimpinan yang dapat menambah agenda & keputusan.', 403);
        return;
      }
      const { agenda_date, title, agenda_summary, decision_text, client_id, project_id, status } =
        req.body || {};
      if (!title || !decision_text) {
        sendError(res, 'Judul agenda dan isi keputusan wajib diisi.', 400);
        return;
      }
      const created = await iddAdminService.createAgendaDecision(req.user!.id, {
        agenda_date: agenda_date || new Date().toISOString().slice(0, 10),
        title,
        agenda_summary,
        decision_text,
        client_id,
        project_id,
        status,
      });
      sendSuccess(res, created, 'Agenda & keputusan berhasil disimpan', 201);
    } catch (error: any) {
      sendError(res, error.message || 'Gagal menyimpan agenda & keputusan', 500);
    }
  }

  async deleteAgendaDecision(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!canManageAgendaDecisions(req.user)) {
        sendError(res, 'Akses ditolak.', 403);
        return;
      }
      await iddAdminService.deleteAgendaDecision(Number(req.params.id));
      sendSuccess(res, { id: Number(req.params.id) }, 'Agenda & keputusan dihapus');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal menghapus agenda & keputusan', 500);
    }
  }

  async updateTaskProgress(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const taskId = Number(req.params.id);
      if (req.user) {
        const existing = await taskService.getTaskById(taskId, req.user.id, Boolean(req.user.is_admin));
        if (existing?.project_id) {
          await projectService.assertCanEditProject(Number(existing.project_id), req.user);
        }
      }
      const progress = Number(req.body?.progress_percent ?? req.body?.progress ?? 0);
      const updated = await iddAdminService.updateTaskProgress(taskId, progress);
      sendSuccess(res, updated, 'Progres tugas diperbarui');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memperbarui progres tugas', error.statusCode || 500);
    }
  }

  async getRoles(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const roles = await iddAdminService.getRoles();
      sendSuccess(res, roles, 'Roles retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat daftar role', 500);
    }
  }

  async createRole(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!isAdminOrSuperAdmin(req.user)) {
        sendError(res, 'Hanya Super Admin / Admin yang dapat menambah role.', 403);
        return;
      }
      const created = await iddAdminService.createRole(String(req.body?.title || ''));
      sendSuccess(res, created, 'Role baru berhasil dibuat', 201);
    } catch (error: any) {
      sendError(res, error.message || 'Gagal membuat role', error.statusCode || 500);
    }
  }

  async getUsers(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!canManageUsersOrRoles(req.user)) {
        sendError(res, 'Anda tidak memiliki izin mengakses manajemen user.', 403);
        return;
      }
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const users = await iddAdminService.getUsers(req.user!, search);
      sendSuccess(res, users, 'Users retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat daftar user', 500);
    }
  }

  async createUser(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!canManageUsersOrRoles(req.user)) {
        sendError(res, 'Anda tidak memiliki izin menambah user.', 403);
        return;
      }
      const { first_name, last_name, email, password, role_id, job_title, is_admin } =
        req.body || {};
      if (!first_name || !email || !password) {
        sendError(res, 'Nama depan, email, dan password wajib diisi.', 400);
        return;
      }
      const allowAdminFlag = isAdminOrSuperAdmin(req.user) ? Boolean(is_admin) : false;
      const created = await iddAdminService.createUser({
        first_name,
        last_name,
        email,
        password,
        role_id,
        job_title,
        is_admin: allowAdminFlag,
      });
      sendSuccess(res, created, 'User berhasil ditambahkan', 201);
    } catch (error: any) {
      sendError(res, error.message || 'Gagal menambah user', error.statusCode || 500);
    }
  }

  async updateUserRole(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!canManageUsersOrRoles(req.user)) {
        sendError(res, 'Anda tidak memiliki izin mengubah role user.', 403);
        return;
      }
      const targetId = Number(req.params.id);
      const updated = await iddAdminService.updateUserRole(targetId, {
        role_id: req.body?.role_id !== undefined ? Number(req.body.role_id) : undefined,
        job_title: req.body?.job_title,
        status: req.body?.status,
      });
      sendSuccess(res, updated, 'Role user berhasil diperbarui');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal mengubah role user', 500);
    }
  }

  async getKabagVisibility(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!isAdminOrSuperAdmin(req.user) && !isKabidRole(req.user)) {
        sendError(res, 'Hanya Admin atau Kabid yang dapat melihat pengaturan lintas-Kabag.', 403);
        return;
      }
      const list = await iddAdminService.getKabagVisibilityList();
      sendSuccess(res, list, 'Kabag visibility rules retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat pengaturan lintas-Kabag', 500);
    }
  }

  async addKabagVisibility(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!isAdminOrSuperAdmin(req.user) && !isKabidRole(req.user)) {
        sendError(res, 'Hanya Admin atau Kabid yang dapat mengatur lintas-Kabag.', 403);
        return;
      }
      const viewerId = Number(req.body?.viewer_user_id || 0);
      const targetProjectId = Number(req.body?.target_project_id || 0);
      const canEdit = Boolean(req.body?.can_edit);
      if (!viewerId || !targetProjectId) {
        sendError(res, 'User Kabag dan Bagian target wajib dipilih.', 400);
        return;
      }
      const list = await iddAdminService.addKabagVisibility(
        req.user!.id,
        viewerId,
        targetProjectId,
        canEdit
      );
      sendSuccess(res, list, 'Izin lintas-Kabag berhasil ditambahkan', 201);
    } catch (error: any) {
      sendError(res, error.message || 'Gagal menambah izin lintas-Kabag', 500);
    }
  }

  async removeKabagVisibility(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!isAdminOrSuperAdmin(req.user) && !isKabidRole(req.user)) {
        sendError(res, 'Akses ditolak.', 403);
        return;
      }
      await iddAdminService.removeKabagVisibility(Number(req.params.id));
      sendSuccess(res, { id: Number(req.params.id) }, 'Izin lintas-Kabag dihapus');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal menghapus izin lintas-Kabag', 500);
    }
  }
}

export const iddAdminController = new IddAdminController();
