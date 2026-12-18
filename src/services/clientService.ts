import { pool, table } from '../config/database.js';
import { RowDataPacket } from 'mysql2';
import { resolveCiFile } from '../utils/ciHelpers.js';
import {
  isAdminOrSuperAdmin,
  isPimpinanRole,
  isClientRole,
  isKabidRole,
  RoleCheckTarget,
} from '../utils/rbac.js';
import { ensureIddSchema } from './iddAdminService.js';

export class ClientService {
  async getClients(user: RoleCheckTarget & { id: number; client_id?: number }) {
    await ensureIddSchema().catch(() => {});

    const clientsTbl = table('clients');
    const projectsTbl = table('projects');
    const membersTbl = table('project_members');
    const tasksTbl = table('tasks');
    const usersTbl = table('users');

    const isAdmin = isAdminOrSuperAdmin(user);
    const isPimpinan = isPimpinanRole(user);
    const isClient = isClientRole(user);
    const isKabid = isKabidRole(user);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT c.id, c.company_name AS name, c.address, c.city, c.phone, c.website,
              c.owner_id, c.managers,
              CONCAT(u.first_name, ' ', u.last_name) AS owner_name,
              u.image AS owner_avatar,
              COUNT(DISTINCT p.id) AS total_projects,
              COUNT(DISTINCT CASE WHEN p.status = 'open' OR p.status_id = 1 THEN p.id END) AS open_projects,
              COUNT(DISTINCT t.id) AS total_tasks,
              COUNT(DISTINCT CASE WHEN t.status = 'done' OR t.status_id IN (3, 4) THEN t.id END) AS completed_tasks,
              ROUND(AVG(COALESCE(t.progress_percent, CASE WHEN t.status = 'done' OR t.status_id IN (3, 4) THEN 100 WHEN t.status = 'in_progress' OR t.status_id = 2 THEN 50 ELSE 0 END))) AS avg_progress,
              (
                c.owner_id = ?
                OR FIND_IN_SET(?, REPLACE(COALESCE(c.managers, ''), ' ', '')) > 0
                OR (? > 0 AND c.id = ?)
                OR EXISTS (
                  SELECT 1 FROM ${projectsTbl} p2
                  JOIN ${membersTbl} pm ON pm.project_id = p2.id AND pm.deleted = 0
                  WHERE p2.client_id = c.id AND p2.deleted = 0 AND pm.user_id = ?
                )
                OR EXISTS (
                  SELECT 1 FROM ${projectsTbl} p3
                  JOIN ${tasksTbl} t3 ON t3.project_id = p3.id AND t3.deleted = 0
                  WHERE p3.client_id = c.id AND p3.deleted = 0
                    AND (t3.assigned_to = ? OR FIND_IN_SET(?, REPLACE(COALESCE(t3.collaborators, ''), ' ', '')) > 0)
                )
              ) AS is_assigned
       FROM ${clientsTbl} c
       LEFT JOIN ${usersTbl} u ON u.id = c.owner_id
       LEFT JOIN ${projectsTbl} p ON p.client_id = c.id AND p.deleted = 0
       LEFT JOIN ${tasksTbl} t ON t.project_id = p.id AND t.deleted = 0
       WHERE c.deleted = 0 AND c.is_lead = 0
       GROUP BY c.id
       ORDER BY is_assigned DESC, c.id ASC`,
      [
        user.id,
        String(user.id),
        Number(user.client_id || 0),
        Number(user.client_id || 0),
        user.id,
        user.id,
        String(user.id),
      ]
    );

    return rows.map((r) => {
      const isAssigned = Boolean(Number(r.is_assigned));
      const managerIds = String(r.managers || '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => n > 0);
      const isDirectOwner = Number(r.owner_id) === user.id || managerIds.includes(user.id);

      const canEdit = isAdmin
        ? true
        : isPimpinan || isClient
        ? false
        : isKabid
        ? isDirectOwner || isAssigned
        : isAssigned;

      const totalTasks = Number(r.total_tasks || 0);
      const completedTasks = Number(r.completed_tasks || 0);
      const progress =
        totalTasks > 0
          ? r.avg_progress !== null && r.avg_progress !== undefined
            ? Number(r.avg_progress)
            : Math.round((completedTasks / totalTasks) * 100)
          : 0;

      const avatar = resolveCiFile(r.owner_avatar, 'profile_images');

      return {
        id: Number(r.id),
        name: r.name,
        address: r.address || null,
        city: r.city || null,
        phone: r.phone || null,
        website: r.website || null,
        owner_id: Number(r.owner_id || 0),
        owner_name: String(r.owner_name || '').trim() || null,
        owner_avatar: avatar?.thumbnailUrl || null,
        total_projects: Number(r.total_projects || 0),
        open_projects: Number(r.open_projects || 0),
        total_tasks: totalTasks,
        completed_tasks: completedTasks,
        progress: Math.min(100, Math.max(0, progress)),
        is_assigned: isAssigned,
        can_edit: canEdit,
      };
    });
  }

  async getClientById(clientId: number, user: RoleCheckTarget & { id: number; client_id?: number }) {
    await ensureIddSchema().catch(() => {});

    const clientsTbl = table('clients');
    const projectsTbl = table('projects');
    const membersTbl = table('project_members');
    const tasksTbl = table('tasks');
    const usersTbl = table('users');
    const statusTbl = table('project_status');
    const visTbl = table('kabag_visibility');

    const isAdmin = isAdminOrSuperAdmin(user);
    const isPimpinan = isPimpinanRole(user);
    const isClient = isClientRole(user);
    const isKabid = isKabidRole(user);

    const [clientRows] = await pool.query<RowDataPacket[]>(
      `SELECT c.id, c.company_name AS name, c.address, c.city, c.phone, c.website,
              c.owner_id, c.managers,
              CONCAT(u.first_name, ' ', u.last_name) AS owner_name,
              u.image AS owner_avatar
       FROM ${clientsTbl} c
       LEFT JOIN ${usersTbl} u ON u.id = c.owner_id
       WHERE c.id = ? AND c.deleted = 0
       LIMIT 1`,
      [clientId]
    );

    if (clientRows.length === 0) {
      throw Object.assign(new Error('Bidang / Client tidak ditemukan'), { statusCode: 404 });
    }

    const c = clientRows[0];
    const managerIds = String(c.managers || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => n > 0);
    const isOwnBidang =
      Number(c.owner_id) === user.id ||
      managerIds.includes(user.id) ||
      (Number(user.client_id || 0) > 0 && Number(user.client_id) === clientId);

    const [projRows] = await pool.query<RowDataPacket[]>(
      `SELECT p.id, p.title, p.description, p.status, p.status_id, p.start_date, p.deadline, p.created_by,
              ps.title AS status_title,
              COUNT(DISTINCT t.id) AS total_tasks,
              COUNT(DISTINCT CASE WHEN t.status = 'done' OR t.status_id IN (3, 4) THEN t.id END) AS completed_tasks,
              ROUND(AVG(COALESCE(t.progress_percent, CASE WHEN t.status = 'done' OR t.status_id IN (3, 4) THEN 100 WHEN t.status = 'in_progress' OR t.status_id = 2 THEN 50 ELSE 0 END))) AS avg_progress,
              (
                p.created_by = ?
                OR EXISTS (SELECT 1 FROM ${membersTbl} pm WHERE pm.project_id = p.id AND pm.user_id = ? AND pm.deleted = 0)
                OR EXISTS (SELECT 1 FROM ${tasksTbl} t2 WHERE t2.project_id = p.id AND t2.deleted = 0 AND (t2.assigned_to = ? OR FIND_IN_SET(?, REPLACE(COALESCE(t2.collaborators, ''), ' ', '')) > 0))
              ) AS is_member_assigned,
              EXISTS (SELECT 1 FROM ${visTbl} kv WHERE kv.target_project_id = p.id AND kv.viewer_user_id = ? AND kv.can_edit = 1) AS has_vis_edit
       FROM ${projectsTbl} p
       LEFT JOIN ${statusTbl} ps ON ps.id = p.status_id
       LEFT JOIN ${tasksTbl} t ON t.project_id = p.id AND t.deleted = 0
       WHERE p.client_id = ? AND p.deleted = 0
       GROUP BY p.id
       ORDER BY is_member_assigned DESC, p.id DESC`,
      [user.id, user.id, user.id, String(user.id), user.id, clientId]
    );

    const projects = projRows.map((p) => {
      const isMemberAssigned = Boolean(Number(p.is_member_assigned));
      const hasVisEdit = Boolean(Number(p.has_vis_edit));
      const isAssigned = isMemberAssigned || (isKabid && isOwnBidang);
      const canEdit = isAdmin
        ? true
        : isPimpinan || isClient
        ? false
        : isKabid
        ? isOwnBidang || isMemberAssigned
        : isMemberAssigned || hasVisEdit;

      const totalTasks = Number(p.total_tasks || 0);
      const completedTasks = Number(p.completed_tasks || 0);
      const progress =
        totalTasks > 0
          ? p.avg_progress !== null && p.avg_progress !== undefined
            ? Number(p.avg_progress)
            : Math.round((completedTasks / totalTasks) * 100)
          : 0;

      return {
        id: Number(p.id),
        title: p.title,
        status: p.status || 'open',
        status_title: p.status_title || p.status || 'Open',
        start_date: p.start_date && !String(p.start_date).startsWith('0000') ? p.start_date : null,
        deadline: p.deadline && !String(p.deadline).startsWith('0000') ? p.deadline : null,
        total_tasks: totalTasks,
        completed_tasks: completedTasks,
        progress: Math.min(100, Math.max(0, progress)),
        is_assigned: isAssigned,
        can_edit: canEdit,
      };
    });

    const totalTasks = projects.reduce((a, b) => a + b.total_tasks, 0);
    const completedTasks = projects.reduce((a, b) => a + b.completed_tasks, 0);
    const progress =
      projects.length > 0
        ? Math.round(projects.reduce((a, b) => a + b.progress, 0) / projects.length)
        : 0;
    const isAssigned = isOwnBidang || projects.some((p) => p.is_assigned);
    const canEdit = isAdmin
      ? true
      : isPimpinan || isClient
      ? false
      : isOwnBidang || projects.some((p) => p.can_edit);

    const avatar = resolveCiFile(c.owner_avatar, 'profile_images');

    return {
      id: Number(c.id),
      name: c.name,
      address: c.address || null,
      city: c.city || null,
      phone: c.phone || null,
      website: c.website || null,
      owner_id: Number(c.owner_id || 0),
      owner_name: String(c.owner_name || '').trim() || null,
      owner_avatar: avatar?.thumbnailUrl || null,
      total_projects: projects.length,
      total_tasks: totalTasks,
      completed_tasks: completedTasks,
      progress,
      is_assigned: isAssigned,
      can_edit: canEdit,
      projects,
    };
  }
}

export const clientService = new ClientService();
