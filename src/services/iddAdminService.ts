import bcrypt from 'bcryptjs';
import { pool, table } from '../config/database.js';
import { RowDataPacket, ResultSetHeader } from 'mysql2';
import { resolveCiFile, toIsoUtc } from '../utils/ciHelpers.js';
import {
  getIddRoleCategory,
  isAdminOrSuperAdmin,
  isPimpinanKhusus,
  isPimpinanRole,
  isKabidRole,
  isKabagRole,
  canManageAgendaDecisions,
  RoleCheckTarget,
} from '../utils/rbac.js';

let schemaEnsured = false;
let schemaPromise: Promise<void> | null = null;

const IDD_ROLE_SEEDS: Array<{ title: string; permissions: string }> = [
  { title: 'Super Admin (NAPINDO)', permissions: 'a:0:{}' },
  { title: 'Admin Aplikasi (Sekretaris)', permissions: 'a:0:{}' },
  { title: 'Pimpinan (Kemenhan)', permissions: 'a:0:{}' },
  { title: 'Pimpinan & Kabid Khusus (Wakil 2)', permissions: 'a:0:{}' },
  { title: 'Kabid', permissions: 'a:0:{}' },
  { title: 'Kabag', permissions: 'a:0:{}' },
  { title: 'Anggota', permissions: 'a:0:{}' },
];

const IDD_KPI_SEEDS = [
  [2025, 'Perusahaan', '1.183', '55 negara peserta', 1],
  [2025, 'Pengunjung', '45.691', '11–14 Juni 2025', 2],
  [2025, 'Delegasi', '323', '42 negara', 3],
  [2025, 'Kepala delegasi', '76', '42 negara', 4],
  [2025, 'Paviliun negara', '32', 'Pameran internasional', 5],
];

const IDD_INDICATOR_SEEDS = [
  ['Perusahaan', 2025, '1.183', 2027, '1.300', '1.210', 1],
  ['Pengunjung', 2025, '45.691', 2027, '50.000', '42.500', 2],
  ['Delegasi', 2025, '323', 2027, '360', '310', 3],
  ['Paviliun negara', 2025, '32', 2027, '36', '31', 4],
  ['MoU ditandatangani', 2025, '34', 2027, '40', '32', 5],
  ['Kontrak ditandatangani', 2025, '44', 2027, '50', '42', 6],
  ['Pertemuan G2G', 2025, '20', 2027, '25', '18', 7],
  ['Media pendukung', 2025, '41', 2027, '50', '45', 8],
];

export async function ensureIddSchema(): Promise<void> {
  if (schemaEnsured) return;
  if (schemaPromise) return schemaPromise;

  schemaPromise = (async () => {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ${table('agenda_decisions')} (
          id INT(11) NOT NULL AUTO_INCREMENT,
          agenda_date DATE NOT NULL,
          title VARCHAR(255) NOT NULL,
          agenda_summary TEXT NULL,
          decision_text TEXT NOT NULL,
          urgency_level ENUM('24_hours','7_days','escalation') NOT NULL DEFAULT '7_days',
          pic_label VARCHAR(150) DEFAULT NULL,
          due_date DATE DEFAULT NULL,
          client_id INT(11) NOT NULL DEFAULT 0,
          project_id INT(11) NOT NULL DEFAULT 0,
          status ENUM('open','in_progress','decided','completed') NOT NULL DEFAULT 'decided',
          created_by INT(11) NOT NULL DEFAULT 0,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          deleted TINYINT(1) NOT NULL DEFAULT 0,
          PRIMARY KEY (id),
          KEY idx_agenda_date (agenda_date)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS ${table('kabag_visibility')} (
          id INT(11) NOT NULL AUTO_INCREMENT,
          viewer_user_id INT(11) NOT NULL,
          target_project_id INT(11) NOT NULL,
          can_edit TINYINT(1) NOT NULL DEFAULT 0,
          created_by INT(11) NOT NULL DEFAULT 0,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uniq_viewer_target (viewer_user_id, target_project_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);

      try {
        await pool.query(
          `ALTER TABLE ${table('tasks')} ADD COLUMN progress_percent TINYINT(3) UNSIGNED NOT NULL DEFAULT 0`
        );
      } catch {
        // Column already exists
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS ${table('idd_kpi_cards')} (
          id INT(11) NOT NULL AUTO_INCREMENT,
          period_year INT(4) NOT NULL DEFAULT 2025,
          title VARCHAR(150) NOT NULL,
          value_display VARCHAR(64) NOT NULL DEFAULT '0',
          subtitle VARCHAR(200) DEFAULT NULL,
          sort_order INT(11) NOT NULL DEFAULT 0,
          created_by INT(11) NOT NULL DEFAULT 0,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          deleted TINYINT(1) NOT NULL DEFAULT 0,
          PRIMARY KEY (id),
          KEY idx_kpi_sort (deleted, sort_order)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS ${table('idd_target_indicators')} (
          id INT(11) NOT NULL AUTO_INCREMENT,
          indicator_name VARCHAR(200) NOT NULL,
          baseline_year INT(4) NOT NULL DEFAULT 2025,
          baseline_value VARCHAR(64) NOT NULL DEFAULT '0',
          target_year INT(4) NOT NULL DEFAULT 2027,
          target_value VARCHAR(64) NOT NULL DEFAULT '0',
          actual_value VARCHAR(64) NOT NULL DEFAULT '0',
          sort_order INT(11) NOT NULL DEFAULT 0,
          created_by INT(11) NOT NULL DEFAULT 0,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          deleted TINYINT(1) NOT NULL DEFAULT 0,
          PRIMARY KEY (id),
          KEY idx_indicator_sort (deleted, sort_order)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);

      for (const alterSql of [
        `ALTER TABLE ${table('agenda_decisions')} ADD COLUMN urgency_level ENUM('24_hours','7_days','escalation') NOT NULL DEFAULT '7_days' AFTER decision_text`,
        `ALTER TABLE ${table('agenda_decisions')} ADD COLUMN pic_label VARCHAR(150) DEFAULT NULL AFTER urgency_level`,
        `ALTER TABLE ${table('agenda_decisions')} ADD COLUMN due_date DATE DEFAULT NULL AFTER pic_label`,
      ]) {
        try {
          await pool.query(alterSql);
        } catch {
          // Column already exists
        }
      }

      // Auto-seed 7 IDD roles (idempotent per LOWER(title), anti-duplikat)
      const rolesTbl = table('roles');
      for (const role of IDD_ROLE_SEEDS) {
        try {
          const [exists] = await pool.query<RowDataPacket[]>(
            `SELECT id FROM ${rolesTbl} WHERE LOWER(title) = LOWER(?) AND deleted = 0 LIMIT 1`,
            [role.title]
          );
          if (exists.length === 0) {
            await pool.query(
              `INSERT INTO ${rolesTbl} (title, permissions, deleted) VALUES (?, ?, 0)`,
              [role.title, role.permissions]
            );
          }
        } catch {
          // Ignore individual seed conflict
        }
      }

      // Auto-seed 5 KPI cards only if table has no active rows
      const [kpiCountRows] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt FROM ${table('idd_kpi_cards')} WHERE deleted = 0`
      );
      if (Number(kpiCountRows[0]?.cnt || 0) === 0) {
        for (const s of IDD_KPI_SEEDS) {
          await pool.query(
            `INSERT INTO ${table('idd_kpi_cards')} (period_year, title, value_display, subtitle, sort_order) VALUES (?, ?, ?, ?, ?)`,
            s
          );
        }
      }

      // Auto-seed 8 Target Indicators only if table has no active rows
      const [indCountRows] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt FROM ${table('idd_target_indicators')} WHERE deleted = 0`
      );
      if (Number(indCountRows[0]?.cnt || 0) === 0) {
        for (const s of IDD_INDICATOR_SEEDS) {
          await pool.query(
            `INSERT INTO ${table('idd_target_indicators')} (indicator_name, baseline_year, baseline_value, target_year, target_value, actual_value, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            s
          );
        }
      }

      // Ensure default project_terminology setting exists without overwriting existing choice
      try {
        const [termRows] = await pool.query<RowDataPacket[]>(
          `SELECT setting_name FROM ${table('settings')} WHERE setting_name = 'project_terminology' LIMIT 1`
        );
        if (termRows.length === 0) {
          await pool.query(
            `INSERT INTO ${table('settings')} (setting_name, setting_value, type, deleted) VALUES ('project_terminology', 'bidang', 'app', 0)`
          );
        }
      } catch {
        // Ignore if settings table structure differs
      }

      schemaEnsured = true;
    } catch {
      // Allow graceful continuation and retry on next request
    } finally {
      schemaPromise = null;
    }
  })();

  return schemaPromise;
}

export class IddAdminService {
  async ensureIddSchema(): Promise<void> {
    return ensureIddSchema();
  }

  /**
   * Executive Dashboard:
   * Summarizes Bidang (permana_clients) -> Bagian (permana_projects) -> Tugas progress %
   * plus latest Riwayat Agenda & Keputusan (without "Arahan Pimpinan").
   */
  async getExecutiveDashboard(user: RoleCheckTarget & { id: number }) {
    await ensureIddSchema();

    const clientsTbl = table('clients');
    const projectsTbl = table('projects');
    const tasksTbl = table('tasks');
    const usersTbl = table('users');

    const roleCategory = getIddRoleCategory(user);
    const canDrillDownAll =
      isAdminOrSuperAdmin(user) || isPimpinanKhusus(user) || isKabidRole(user);

    // Fetch active Bidang (clients where is_lead = 0 and deleted = 0)
    const [bidangRows] = await pool.query<RowDataPacket[]>(
      `SELECT c.id, c.company_name AS name, c.address, c.managers, c.owner_id,
              CONCAT(u.first_name, ' ', u.last_name) AS owner_name
       FROM ${clientsTbl} c
       LEFT JOIN ${usersTbl} u ON u.id = c.owner_id
       WHERE c.deleted = 0 AND c.is_lead = 0
       ORDER BY c.id ASC`
    );

    // Fetch active Bagian (projects) with task counts (done / in_progress / overdue) & progress %
    const [bagianRows] = await pool.query<RowDataPacket[]>(
      `SELECT p.id, p.title, p.client_id, p.status, p.start_date, p.deadline,
              COUNT(t.id) AS total_tasks,
              SUM(CASE WHEN t.status = 'done' OR t.status_id IN (3, 4) THEN 1 ELSE 0 END) AS completed_tasks,
              SUM(CASE
                WHEN NOT (t.status = 'done' OR t.status_id IN (3, 4))
                     AND t.deadline IS NOT NULL
                     AND t.deadline != '0000-00-00'
                     AND t.deadline < CURDATE()
                THEN 1 ELSE 0 END) AS overdue_tasks,
              COALESCE(AVG(
                CASE
                  WHEN t.progress_percent > 0 THEN t.progress_percent
                  WHEN t.status = 'done' OR t.status_id IN (3, 4) THEN 100
                  WHEN t.status = 'in_progress' OR t.status_id = 2 THEN 50
                  ELSE 0
                END
              ), 0) AS avg_progress
       FROM ${projectsTbl} p
       LEFT JOIN ${tasksTbl} t ON t.project_id = p.id AND t.deleted = 0
       WHERE p.deleted = 0
       GROUP BY p.id
       ORDER BY p.id DESC`
    );

    const bagianByBidang = new Map<number, any[]>();
    for (const b of bagianRows) {
      const cid = Number(b.client_id || 0);
      const totalTasks = Number(b.total_tasks || 0);
      const completedTasks = Number(b.completed_tasks || 0);
      const overdueTasks = Number(b.overdue_tasks || 0);
      const progressPct =
        totalTasks > 0 ? Math.round(Number(b.avg_progress || 0)) : 0;

      const entry = {
        id: Number(b.id),
        title: b.title,
        status: b.status,
        start_date: b.start_date,
        deadline: b.deadline,
        total_tasks: totalTasks,
        completed_tasks: completedTasks,
        overdue_tasks: overdueTasks,
        progress_percent: Math.min(100, Math.max(0, progressPct)),
      };
      if (!bagianByBidang.has(cid)) bagianByBidang.set(cid, []);
      bagianByBidang.get(cid)!.push(entry);
    }

    let highestOverdueName: string | null = null;
    let highestOverduePct = 0;

    const bidangSummary = bidangRows.map((c) => {
      const cid = Number(c.id);
      const bagianList = bagianByBidang.get(cid) || [];
      const totalBagian = bagianList.length;
      const totalTasks = bagianList.reduce((acc, x) => acc + x.total_tasks, 0);
      const completedTasks = bagianList.reduce((acc, x) => acc + x.completed_tasks, 0);
      const overdueTasks = bagianList.reduce((acc, x) => acc + (x.overdue_tasks || 0), 0);
      const inProgressTasks = Math.max(0, totalTasks - completedTasks - overdueTasks);

      const donePercent = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
      const overduePercent = totalTasks > 0 ? Math.round((overdueTasks / totalTasks) * 100) : 0;
      const inProgressPercent = totalTasks > 0 ? Math.max(0, 100 - donePercent - overduePercent) : 0;

      if (overduePercent > highestOverduePct) {
        highestOverduePct = overduePercent;
        highestOverdueName = c.name;
      }

      const avgProgress =
        totalBagian > 0
          ? Math.round(
              bagianList.reduce((acc, x) => acc + x.progress_percent, 0) / totalBagian
            )
          : 0;

      const managerIds = String(c.managers || '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => n > 0);
      const isOwnBidang =
        Number(c.owner_id) === user.id || managerIds.includes(user.id);

      return {
        id: cid,
        name: c.name,
        owner_name: String(c.owner_name || '').trim() || null,
        is_own_bidang: isOwnBidang,
        total_bagian: totalBagian,
        total_tasks: totalTasks,
        completed_tasks: completedTasks,
        in_progress_tasks: inProgressTasks,
        overdue_tasks: overdueTasks,
        done_percent: donePercent,
        in_progress_percent: inProgressPercent,
        overdue_percent: overduePercent,
        progress_percent: avgProgress,
        // Pimpinan (non-Bu Erike) sees summary; Bu Erike (Wakil 2), Admin & Kabid can drill down to Bagian list
        bagian_list: canDrillDownAll || isOwnBidang ? bagianList : [],
      };
    });

    const overallTotalTasks = bidangSummary.reduce((a, b) => a + b.total_tasks, 0);
    const overallCompleted = bidangSummary.reduce((a, b) => a + b.completed_tasks, 0);
    const overallProgress =
      overallTotalTasks > 0
        ? Math.round((overallCompleted / overallTotalTasks) * 100)
        : 0;

    const [kpiRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, period_year, title, value_display, subtitle, sort_order
       FROM ${table('idd_kpi_cards')}
       WHERE deleted = 0
       ORDER BY sort_order ASC, id ASC`
    );

    const [indicatorRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, indicator_name, baseline_year, baseline_value, target_year, target_value, actual_value, sort_order
       FROM ${table('idd_target_indicators')}
       WHERE deleted = 0
       ORDER BY sort_order ASC, id ASC`
    );

    const baselineYear = indicatorRows.length > 0 ? Number(indicatorRows[0].baseline_year || 2025) : 2025;
    const targetYear = indicatorRows.length > 0 ? Number(indicatorRows[0].target_year || 2027) : 2027;

    const agendaDecisions = await this.getAgendaDecisions(15);

    return {
      role_category: roleCategory,
      can_drill_down: canDrillDownAll,
      can_manage_agenda: canManageAgendaDecisions(user),
      baseline_year: baselineYear,
      target_year: targetYear,
      kpi_cards: kpiRows.map((k) => ({
        id: Number(k.id),
        period_year: Number(k.period_year || 2025),
        title: k.title,
        value_display: k.value_display,
        subtitle: k.subtitle || '',
      })),
      target_indicators: indicatorRows.map((i) => ({
        id: Number(i.id),
        indicator_name: i.indicator_name,
        baseline_year: Number(i.baseline_year || 2025),
        baseline_value: i.baseline_value,
        target_year: Number(i.target_year || 2027),
        target_value: i.target_value,
        actual_value: i.actual_value,
      })),
      highest_overdue_bidang: highestOverdueName
        ? { name: highestOverdueName, overdue_percent: highestOverduePct }
        : null,
      overall: {
        total_bidang: bidangSummary.length,
        total_bagian: bagianRows.length,
        total_tasks: overallTotalTasks,
        completed_tasks: overallCompleted,
        progress_percent: overallProgress,
      },
      bidang_summary: bidangSummary,
      agenda_decisions: agendaDecisions,
    };
  }

  // ============================================================================
  // Riwayat Agenda & Keputusan
  // ============================================================================
  async getAgendaDecisions(limit = 50, clientId?: number) {
    await ensureIddSchema();
    const tbl = table('agenda_decisions');
    const clientsTbl = table('clients');
    const usersTbl = table('users');

    const params: any[] = [];
    let where = `WHERE a.deleted = 0`;
    if (clientId && clientId > 0) {
      where += ` AND a.client_id = ?`;
      params.push(clientId);
    }
    params.push(Math.min(limit, 100));

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT a.*, c.company_name AS bidang_name,
              CONCAT(u.first_name, ' ', u.last_name) AS creator_name
       FROM ${tbl} a
       LEFT JOIN ${clientsTbl} c ON c.id = a.client_id
       LEFT JOIN ${usersTbl} u ON u.id = a.created_by
       ${where}
       ORDER BY a.agenda_date DESC, a.id DESC
       LIMIT ?`,
      params
    );

    return rows.map((r) => ({
      id: Number(r.id),
      agenda_date: r.agenda_date,
      title: r.title,
      agenda_summary: r.agenda_summary || '',
      decision_text: r.decision_text,
      urgency_level: r.urgency_level || '7_days',
      pic_label: r.pic_label || null,
      due_date: r.due_date || null,
      client_id: Number(r.client_id || 0),
      bidang_name: r.bidang_name || 'Umum',
      project_id: Number(r.project_id || 0),
      status: r.status || 'decided',
      created_by: Number(r.created_by || 0),
      creator_name: String(r.creator_name || '').trim() || 'Admin',
      created_at: toIsoUtc(r.created_at),
    }));
  }

  async createAgendaDecision(
    userId: number,
    data: {
      agenda_date: string;
      title: string;
      agenda_summary?: string;
      decision_text: string;
      client_id?: number;
      project_id?: number;
      status?: string;
    }
  ) {
    await ensureIddSchema();
    const validStatuses = new Set(['open', 'in_progress', 'decided', 'completed']);
    const status = validStatuses.has(data.status || '') ? data.status! : 'decided';

    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO ${table('agenda_decisions')}
       (agenda_date, title, agenda_summary, decision_text, client_id, project_id, status, created_by, created_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), 0)`,
      [
        data.agenda_date,
        data.title.trim(),
        (data.agenda_summary || '').trim(),
        data.decision_text.trim(),
        Number(data.client_id || 0),
        Number(data.project_id || 0),
        status,
        userId,
      ]
    );

    const list = await this.getAgendaDecisions(1);
    return list.find((x) => x.id === Number(res.insertId)) || list[0];
  }

  async deleteAgendaDecision(id: number): Promise<void> {
    await ensureIddSchema();
    await pool.query(
      `UPDATE ${table('agenda_decisions')} SET deleted = 1 WHERE id = ?`,
      [id]
    );
  }

  // ============================================================================
  // Task Progress Percentage (0 - 100%)
  // ============================================================================
  async updateTaskProgress(taskId: number, progressPercent: number) {
    await ensureIddSchema();
    const clamped = Math.max(0, Math.min(100, Math.round(Number(progressPercent) || 0)));
    // Optionally sync status_id: 100% -> Done (3), 1..99% -> In Progress (2) if currently To Do (1)
    if (clamped === 100) {
      await pool.query(
        `UPDATE ${table('tasks')} SET progress_percent = 100, status_id = 3 WHERE id = ? AND deleted = 0`,
        [taskId]
      );
    } else if (clamped > 0) {
      await pool.query(
        `UPDATE ${table('tasks')}
         SET progress_percent = ?, status_id = IF(status_id = 1, 2, status_id)
         WHERE id = ? AND deleted = 0`,
        [clamped, taskId]
      );
    } else {
      await pool.query(
        `UPDATE ${table('tasks')} SET progress_percent = 0 WHERE id = ? AND deleted = 0`,
        [taskId]
      );
    }
    return { id: taskId, progress_percent: clamped };
  }

  // ============================================================================
  // Modul User, Role, User-Role & Lintas-Kabag (Mobile)
  // ============================================================================
  async getRoles() {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, title, permissions FROM ${table('roles')} WHERE deleted = 0 ORDER BY id ASC`
    );
    return rows.map((r) => ({
      id: Number(r.id),
      title: r.title,
      permissions: r.permissions || '',
    }));
  }

  async createRole(title: string) {
    const clean = title.trim();
    if (!clean) throw Object.assign(new Error('Nama role wajib diisi'), { statusCode: 400 });
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO ${table('roles')} (title, permissions, deleted) VALUES (?, 'a:0:{}', 0)`,
      [clean]
    );
    return { id: Number(res.insertId), title: clean };
  }

  async getUsers(requester: RoleCheckTarget & { id: number }, search?: string) {
    const usrTbl = table('users');
    const roleTbl = table('roles');
    const params: any[] = [];
    let where = `WHERE u.deleted = 0`;

    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      where += ` AND (CONCAT(u.first_name, ' ', u.last_name) LIKE ? OR u.email LIKE ? OR r.title LIKE ?)`;
      params.push(q, q, q);
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.user_type, u.is_admin,
              u.role_id, u.job_title, u.status, u.image, u.client_id,
              r.title AS role_title
       FROM ${usrTbl} u
       LEFT JOIN ${roleTbl} r ON r.id = u.role_id AND r.deleted = 0
       ${where}
       ORDER BY u.is_admin DESC, u.id DESC
       LIMIT 150`,
      params
    );

    const isSuperOrAdmin = isAdminOrSuperAdmin(requester);
    const isKabid = isKabidRole(requester);
    const isKabag = isKabagRole(requester);

    return rows
      .map((u) => {
        const avatar = resolveCiFile(u.image, 'profile_images');
        return {
          id: Number(u.id),
          first_name: u.first_name || '',
          last_name: u.last_name || '',
          name: `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email,
          email: u.email,
          user_type: u.user_type || 'staff',
          is_admin: Number(u.is_admin) === 1,
          role_id: Number(u.role_id || 0),
          role_title: u.role_title || (Number(u.is_admin) === 1 ? 'Super Admin' : 'Staff'),
          job_title: u.job_title || '',
          status: u.status || 'active',
          client_id: Number(u.client_id || 0),
          avatar: avatar?.thumbnailUrl || null,
        };
      })
      .filter((u) => {
        if (isSuperOrAdmin) return true;
        if (isKabid) return !u.is_admin;
        if (isKabag) {
          const rt = (u.role_title || '').toLowerCase();
          return !u.is_admin && !rt.includes('pimpinan') && !rt.includes('kabid');
        }
        return false;
      });
  }

  async createUser(data: {
    first_name: string;
    last_name?: string;
    email: string;
    password: string;
    role_id?: number;
    job_title?: string;
    is_admin?: boolean;
  }) {
    const email = data.email.trim().toLowerCase();
    const [exists] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM ${table('users')} WHERE email = ? AND deleted = 0 LIMIT 1`,
      [email]
    );
    if (exists.length > 0) {
      throw Object.assign(new Error('Email sudah terdaftar di sistem'), { statusCode: 400 });
    }

    const hashedPassword = await bcrypt.hash(data.password, 10);
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO ${table('users')}
       (first_name, last_name, user_type, is_admin, role_id, email, password, status, job_title, disable_login, created_at, deleted)
       VALUES (?, ?, 'staff', ?, ?, ?, ?, 'active', ?, 0, UTC_TIMESTAMP(), 0)`,
      [
        data.first_name.trim(),
        (data.last_name || '').trim(),
        data.is_admin ? 1 : 0,
        Number(data.role_id || 0),
        email,
        hashedPassword,
        (data.job_title || '').trim(),
      ]
    );

    return {
      id: Number(res.insertId),
      first_name: data.first_name.trim(),
      last_name: (data.last_name || '').trim(),
      email,
      role_id: Number(data.role_id || 0),
    };
  }

  async updateUserRole(
    targetUserId: number,
    data: { role_id?: number; job_title?: string; status?: 'active' | 'inactive' }
  ) {
    const sets: string[] = [];
    const params: any[] = [];
    if (data.role_id !== undefined) {
      sets.push('role_id = ?');
      params.push(Number(data.role_id));
    }
    if (data.job_title !== undefined) {
      sets.push('job_title = ?');
      params.push(data.job_title.trim());
    }
    if (data.status === 'active' || data.status === 'inactive') {
      sets.push('status = ?');
      params.push(data.status);
    }
    if (sets.length === 0) return { id: targetUserId };

    params.push(targetUserId);
    await pool.query(
      `UPDATE ${table('users')} SET ${sets.join(', ')} WHERE id = ? AND deleted = 0`,
      params
    );
    return { id: targetUserId, ...data };
  }

  // ============================================================================
  // Pengaturan Visibilitas Lintas-Kabag
  // ============================================================================
  async getKabagVisibilityList() {
    await ensureIddSchema();
    const visTbl = table('kabag_visibility');
    const usrTbl = table('users');
    const projTbl = table('projects');

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT v.id, v.viewer_user_id, v.target_project_id, v.can_edit, v.created_at,
              CONCAT(u.first_name, ' ', u.last_name) AS viewer_name,
              p.title AS target_project_title
       FROM ${visTbl} v
       LEFT JOIN ${usrTbl} u ON u.id = v.viewer_user_id
       LEFT JOIN ${projTbl} p ON p.id = v.target_project_id
       ORDER BY v.id DESC`
    );

    return rows.map((r) => ({
      id: Number(r.id),
      viewer_user_id: Number(r.viewer_user_id),
      viewer_name: String(r.viewer_name || '').trim() || `User #${r.viewer_user_id}`,
      target_project_id: Number(r.target_project_id),
      target_project_title: r.target_project_title || `Bagian #${r.target_project_id}`,
      can_edit: Number(r.can_edit) === 1,
    }));
  }

  async addKabagVisibility(
    createdBy: number,
    viewerUserId: number,
    targetProjectId: number,
    canEdit = false
  ) {
    await ensureIddSchema();
    await pool.query(
      `INSERT INTO ${table('kabag_visibility')} (viewer_user_id, target_project_id, can_edit, created_by)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE can_edit = VALUES(can_edit)`,
      [viewerUserId, targetProjectId, canEdit ? 1 : 0, createdBy]
    );
    return this.getKabagVisibilityList();
  }

  async removeKabagVisibility(id: number): Promise<void> {
    await ensureIddSchema();
    await pool.query(`DELETE FROM ${table('kabag_visibility')} WHERE id = ?`, [id]);
  }
}

export const iddAdminService = new IddAdminService();
