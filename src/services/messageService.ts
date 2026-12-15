import fs from 'fs';
import { pool, table } from '../config/database.js';
import { RowDataPacket, ResultSetHeader } from 'mysql2';
import { resolveCiFile, stripHtml, toIsoUtc } from '../utils/ciHelpers.js';
import { googleDriveService } from './googleDriveService.js';
import { pusherService } from './pusherService.js';

function serializeMessageFile(
  fileName: string,
  fileSize: number,
  fileId?: string | null,
  serviceType?: string | null
): string {
  const fn = fileName || '';
  const size = Math.max(0, Number(fileSize || 0));
  if (serviceType === 'google' && fileId) {
    return `a:1:{i:0;a:4:{s:9:"file_name";s:${Buffer.byteLength(fn)}:"${fn}";s:9:"file_size";i:${size};s:7:"file_id";s:${Buffer.byteLength(fileId)}:"${fileId}";s:12:"service_type";s:6:"google";}}`;
  }
  return `a:1:{i:0;a:2:{s:9:"file_name";s:${Buffer.byteLength(fn)}:"${fn}";s:9:"file_size";i:${size};}}`;
}

const AUDIO_EXTENSIONS = new Set(['m4a', 'mp3', 'wav', 'ogg', 'webm', 'aac', 'wma', 'amr', 'opus']);

function isAudioFileName(fileName: string): boolean {
  if (!fileName) return false;
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  return AUDIO_EXTENSIONS.has(ext);
}

function parseSerializedFiles(raw: string | null | undefined): any[] {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'a:0:{}') return [];

  const results: any[] = [];
  const blockRegex = /a:\d+:\{([^{}]+)\}/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRegex.exec(trimmed)) !== null) {
    const inner = blockMatch[1];
    const fnMatch = inner.match(/s:9:"file_name";s:\d+:"([^"]+)"/);
    if (!fnMatch) continue;
    const fileName = fnMatch[1];
    const sizeMatch = inner.match(/s:9:"file_size";(?:i:(\d+)|s:\d+:"(\d+)")/);
    const fileSize = Number(sizeMatch?.[1] || sizeMatch?.[2] || 0);
    const idMatch = inner.match(/s:7:"file_id";s:\d+:"([^"]*)"/);
    const svcMatch = inner.match(/s:12:"service_type";s:\d+:"([^"]*)"/);

    const resolved = resolveCiFile(
      {
        file_name: fileName,
        file_id: idMatch?.[1] || null,
        service_type: svcMatch?.[1] || null,
      },
      'timeline_files',
      false
    );
    if (resolved) {
      results.push({
        file_name: resolved.fileName,
        original_name: resolved.originalName,
        file_size: fileSize,
        file_id: resolved.fileId,
        service_type: resolved.serviceType,
        is_image: resolved.isImage,
        is_audio: isAudioFileName(resolved.fileName),
        url: resolved.url,
        thumbnail_url: resolved.thumbnailUrl,
        download_url: resolved.downloadUrl,
      });
    }
  }
  return results;
}

function isUserOnline(lastOnline: string | null | undefined): boolean {
  if (!lastOnline) return false;
  const iso = toIsoUtc(lastOnline);
  if (!iso) return false;
  const diffMs = Date.now() - new Date(iso).getTime();
  return diffMs >= 0 && diffMs <= 5 * 60 * 1000;
}

export class MessageService {
  /**
   * Lists 1-on-1 conversations (threads) synced with `permana_messages` in PAAS.
   */
  async getConversations(userId: number, limit = 40) {
    const msgTbl = table('messages');
    const usrTbl = table('users');

    // Fetch all root threads where user is participant and not deleted by user
    const [roots] = await pool.query<RowDataPacket[]>(
      `SELECT m.id, m.subject, m.message, m.created_at, m.from_user_id, m.to_user_id, m.status, m.files,
              u.id AS other_id, CONCAT(u.first_name, ' ', u.last_name) AS other_name,
              u.job_title AS other_job_title, u.user_type AS other_user_type,
              u.image AS other_image, u.last_online AS other_last_online
       FROM ${msgTbl} m
       LEFT JOIN ${usrTbl} u
         ON u.id = IF(m.from_user_id = ?, m.to_user_id, m.from_user_id)
       WHERE m.deleted = 0
         AND m.message_id = 0
         AND (m.from_user_id = ? OR m.to_user_id = ?)
         AND FIND_IN_SET(?, IFNULL(m.deleted_by_users, '')) = 0
       ORDER BY m.id DESC
       LIMIT ?`,
      [userId, userId, userId, String(userId), Math.min(limit, 100)]
    );

    if (roots.length === 0) {
      return { conversations: [], total_unread: 0 };
    }

    const threadIds = roots.map((r) => Number(r.id));
    const placeholders = threadIds.map(() => '?').join(',');

    // Get latest reply & unread count per thread
    const [replyStats] = await pool.query<RowDataPacket[]>(
      `SELECT message_id AS thread_id,
              MAX(id) AS last_reply_id,
              SUM(CASE WHEN to_user_id = ? AND status = 'unread' THEN 1 ELSE 0 END) AS unread_replies
       FROM ${msgTbl}
       WHERE deleted = 0
         AND message_id IN (${placeholders})
         AND FIND_IN_SET(?, IFNULL(deleted_by_users, '')) = 0
       GROUP BY message_id`,
      [userId, ...threadIds, String(userId)]
    );

    const statsMap = new Map<number, { lastReplyId: number; unreadReplies: number }>();
    const lastReplyIds: number[] = [];
    for (const s of replyStats) {
      const tid = Number(s.thread_id);
      const lrid = Number(s.last_reply_id || 0);
      statsMap.set(tid, {
        lastReplyId: lrid,
        unreadReplies: Number(s.unread_replies || 0),
      });
      if (lrid > 0) lastReplyIds.push(lrid);
    }

    const latestReplyMap = new Map<number, RowDataPacket>();
    if (lastReplyIds.length > 0) {
      const rpPh = lastReplyIds.map(() => '?').join(',');
      const [latestReplies] = await pool.query<RowDataPacket[]>(
        `SELECT id, message_id, message, created_at, from_user_id, to_user_id, status, files
         FROM ${msgTbl}
         WHERE id IN (${rpPh})`,
        lastReplyIds
      );
      for (const r of latestReplies) {
        latestReplyMap.set(Number(r.message_id), r);
      }
    }

    let totalUnread = 0;
    const conversations = roots.map((root) => {
      const threadId = Number(root.id);
      const stat = statsMap.get(threadId);
      const latest = latestReplyMap.get(threadId);

      const rootUnread = Number(root.to_user_id) === userId && root.status === 'unread' ? 1 : 0;
      const unreadCount = rootUnread + (stat?.unreadReplies || 0);
      totalUnread += unreadCount;

      const effectiveMsg = latest ? latest.message : root.message;
      const effectiveFiles = latest ? latest.files : root.files;
      const effectiveCreatedAt = latest ? latest.created_at : root.created_at;
      const effectiveFromId = Number(latest ? latest.from_user_id : root.from_user_id);

      const attachments = parseSerializedFiles(effectiveFiles);
      const cleanText = stripHtml(effectiveMsg);
      const preview =
        cleanText || (attachments.length > 0 ? `📎 ${attachments[0].original_name}` : root.subject || '');

      const otherAvatar = resolveCiFile(root.other_image, 'profile_images');

      return {
        thread_id: threadId,
        subject: root.subject || 'Chat',
        last_message: preview,
        last_message_at: toIsoUtc(effectiveCreatedAt),
        last_from_user_id: effectiveFromId,
        unread_count: unreadCount,
        has_attachments: attachments.length > 0,
        other_user: {
          id: Number(root.other_id || 0),
          name: String(root.other_name || '').trim() || `User #${root.other_id || 0}`,
          job_title: root.other_job_title || '',
          user_type: root.other_user_type || 'staff',
          avatar: otherAvatar?.thumbnailUrl || null,
          is_online: isUserOnline(root.other_last_online),
          last_online: toIsoUtc(root.other_last_online),
        },
      };
    });

    conversations.sort((a, b) => {
      const ta = a.last_message_at ? new Date(a.last_message_at).getTime() : 0;
      const tb = b.last_message_at ? new Date(b.last_message_at).getTime() : 0;
      return tb - ta;
    });

    return { conversations, total_unread: totalUnread };
  }

  async getUnreadCount(userId: number): Promise<number> {
    const msgTbl = table('messages');
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(id) AS total
       FROM ${msgTbl}
       WHERE deleted = 0
         AND to_user_id = ?
         AND status = 'unread'
         AND FIND_IN_SET(?, IFNULL(deleted_by_users, '')) = 0`,
      [userId, String(userId)]
    );
    return Number(rows[0]?.total || 0);
  }

  async getRecipients(userId: number, userType: string, search?: string) {
    const usrTbl = table('users');
    const params: any[] = [userId];
    let where = `WHERE deleted = 0 AND status = 'active' AND id != ?`;

    // Clients can message staff; staff can message staff & client contacts
    if (String(userType || '').toLowerCase() === 'client') {
      where += ` AND user_type = 'staff'`;
    } else {
      where += ` AND user_type IN ('staff', 'client')`;
    }

    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      where += ` AND (CONCAT(first_name, ' ', last_name) LIKE ? OR email LIKE ? OR job_title LIKE ?)`;
      params.push(q, q, q);
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, first_name, last_name, email, job_title, user_type, image, last_online
       FROM ${usrTbl}
       ${where}
       ORDER BY user_type DESC, first_name ASC, last_name ASC
       LIMIT 100`,
      params
    );

    return rows.map((u) => {
      const avatar = resolveCiFile(u.image, 'profile_images');
      return {
        id: Number(u.id),
        name: `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email,
        email: u.email || '',
        job_title: u.job_title || '',
        user_type: u.user_type || 'staff',
        avatar: avatar?.thumbnailUrl || null,
        is_online: isUserOnline(u.last_online),
        last_online: toIsoUtc(u.last_online),
      };
    });
  }

  /**
   * Lists users currently online (last_online within the last 5 minutes, matching PAAS `is_online_user()`).
   */
  async getOnlineUsers(userId: number, userType: string) {
    const usrTbl = table('users');
    let typeFilter = `user_type IN ('staff', 'client')`;
    if (String(userType || '').toLowerCase() === 'client') {
      typeFilter = `user_type = 'staff'`;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, first_name, last_name, email, job_title, user_type, image, last_online
       FROM ${usrTbl}
       WHERE deleted = 0
         AND status = 'active'
         AND id != ?
         AND ${typeFilter}
         AND last_online IS NOT NULL
         AND TIMESTAMPDIFF(SECOND, last_online, UTC_TIMESTAMP()) <= 300
       ORDER BY last_online DESC
       LIMIT 50`,
      [userId]
    );

    return rows.map((u) => {
      const avatar = resolveCiFile(u.image, 'profile_images');
      return {
        id: Number(u.id),
        name: `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email,
        email: u.email || '',
        job_title: u.job_title || '',
        user_type: u.user_type || 'staff',
        avatar: avatar?.thumbnailUrl || null,
        is_online: true,
        last_online: toIsoUtc(u.last_online),
      };
    });
  }

  async getThreadMessages(threadId: number, userId: number, limit = 80) {
    const msgTbl = table('messages');
    const usrTbl = table('users');

    const [rootRows] = await pool.query<RowDataPacket[]>(
      `SELECT m.*,
              u.id AS other_id, CONCAT(u.first_name, ' ', u.last_name) AS other_name,
              u.job_title AS other_job_title, u.user_type AS other_user_type,
              u.image AS other_image, u.last_online AS other_last_online
       FROM ${msgTbl} m
       LEFT JOIN ${usrTbl} u
         ON u.id = IF(m.from_user_id = ?, m.to_user_id, m.from_user_id)
       WHERE m.id = ? AND m.deleted = 0
       LIMIT 1`,
      [userId, threadId]
    );

    if (rootRows.length === 0) {
      throw Object.assign(new Error('Percakapan tidak ditemukan'), { statusCode: 404 });
    }

    const root = rootRows[0];
    if (Number(root.from_user_id) !== userId && Number(root.to_user_id) !== userId) {
      throw Object.assign(new Error('Anda tidak memiliki akses ke percakapan ini'), {
        statusCode: 403,
      });
    }

    // Mark unread messages in this thread addressed to current user as read
    await this.markThreadAsRead(threadId, userId);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT m.id, m.subject, m.message, m.created_at, m.from_user_id, m.to_user_id,
              m.status, m.message_id, m.files,
              CONCAT(u.first_name, ' ', u.last_name) AS sender_name,
              u.image AS sender_image
       FROM ${msgTbl} m
       LEFT JOIN ${usrTbl} u ON u.id = m.from_user_id
       WHERE m.deleted = 0
         AND (m.id = ? OR m.message_id = ?)
         AND FIND_IN_SET(?, IFNULL(m.deleted_by_users, '')) = 0
       ORDER BY m.id ASC
       LIMIT ?`,
      [threadId, threadId, String(userId), Math.min(limit, 200)]
    );

    const messages = rows.map((r) => {
      const senderAvatar = resolveCiFile(r.sender_image, 'profile_images');
      return {
        id: Number(r.id),
        thread_id: threadId,
        from_user_id: Number(r.from_user_id),
        to_user_id: Number(r.to_user_id),
        sender_name: String(r.sender_name || '').trim() || `User #${r.from_user_id}`,
        sender_avatar: senderAvatar?.thumbnailUrl || null,
        subject: r.subject || '',
        message: stripHtml(r.message),
        status: r.status || 'unread',
        is_mine: Number(r.from_user_id) === userId,
        attachments: parseSerializedFiles(r.files),
        created_at: toIsoUtc(r.created_at),
      };
    });

    const otherAvatar = resolveCiFile(root.other_image, 'profile_images');

    return {
      thread: {
        thread_id: threadId,
        subject: root.subject || 'Chat',
        other_user: {
          id: Number(root.other_id || 0),
          name: String(root.other_name || '').trim() || `User #${root.other_id || 0}`,
          job_title: root.other_job_title || '',
          user_type: root.other_user_type || 'staff',
          avatar: otherAvatar?.thumbnailUrl || null,
          is_online: isUserOnline(root.other_last_online),
          last_online: toIsoUtc(root.other_last_online),
        },
      },
      messages,
    };
  }

  async markThreadAsRead(threadId: number, userId: number): Promise<void> {
    const msgTbl = table('messages');
    await pool.query(
      `UPDATE ${msgTbl}
       SET status = 'read'
       WHERE (id = ? OR message_id = ?)
         AND to_user_id = ?
         AND status = 'unread'`,
      [threadId, threadId, userId]
    );
  }

  async sendMessage(params: {
    fromUserId: number;
    toUserId?: number;
    threadId?: number;
    subject?: string;
    message?: string;
    file?: Express.Multer.File;
  }) {
    const { fromUserId, file } = params;
    const msgTbl = table('messages');
    const usrTbl = table('users');

    let targetThreadId = params.threadId ? Number(params.threadId) : 0;
    let toUserId = params.toUserId ? Number(params.toUserId) : 0;

    if (targetThreadId > 0) {
      const [rootRows] = await pool.query<RowDataPacket[]>(
        `SELECT id, from_user_id, to_user_id FROM ${msgTbl} WHERE id = ? AND deleted = 0 LIMIT 1`,
        [targetThreadId]
      );
      if (rootRows.length === 0) {
        throw Object.assign(new Error('Percakapan tidak ditemukan'), { statusCode: 404 });
      }
      const root = rootRows[0];
      if (Number(root.from_user_id) !== fromUserId && Number(root.to_user_id) !== fromUserId) {
        throw Object.assign(new Error('Anda tidak memiliki akses ke percakapan ini'), {
          statusCode: 403,
        });
      }
      toUserId =
        Number(root.from_user_id) === fromUserId
          ? Number(root.to_user_id)
          : Number(root.from_user_id);
    } else {
      if (!toUserId || toUserId === fromUserId) {
        throw Object.assign(new Error('Penerima pesan tidak valid'), { statusCode: 400 });
      }
      // Reuse the latest existing 1-on-1 thread between these two users so chat stays unified like WhatsApp
      const [existingThread] = await pool.query<RowDataPacket[]>(
        `SELECT id FROM ${msgTbl}
         WHERE deleted = 0
           AND message_id = 0
           AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?))
           AND FIND_IN_SET(?, IFNULL(deleted_by_users, '')) = 0
         ORDER BY id DESC
         LIMIT 1`,
        [fromUserId, toUserId, toUserId, fromUserId, String(fromUserId)]
      );
      if (existingThread.length > 0 && !params.subject) {
        targetThreadId = Number(existingThread[0].id);
      }
    }

    const cleanMessage = (params.message || '').trim();
    if (!cleanMessage && !file) {
      throw Object.assign(new Error('Pesan atau lampiran tidak boleh kosong'), { statusCode: 400 });
    }

    let serializedFiles = 'a:0:{}';
    if (file) {
      try {
        fs.chmodSync(file.path, 0o664);
      } catch {
        // ignore chmod error
      }
      const driveRes = await googleDriveService.uploadFile(
        file.path,
        file.filename,
        file.mimetype,
        'timeline_files'
      );
      serializedFiles = serializeMessageFile(
        file.filename,
        file.size,
        driveRes?.file_id || null,
        driveRes?.service_type || null
      );
    }

    const finalMessage = cleanMessage || (file ? `Mengirim lampiran: ${file.originalname}` : '');
    const subject = targetThreadId > 0 ? '' : (params.subject || 'Chat').trim();

    const [insertRes] = await pool.query<ResultSetHeader>(
      `INSERT INTO ${msgTbl}
       (subject, message, created_at, from_user_id, to_user_id, status, message_id, deleted, files, deleted_by_users)
       VALUES (?, ?, UTC_TIMESTAMP(), ?, ?, 'unread', ?, 0, ?, '')`,
      [subject, finalMessage, fromUserId, toUserId, targetThreadId, serializedFiles]
    );

    const newId = Number(insertRes.insertId);
    const parentThreadId = targetThreadId > 0 ? targetThreadId : newId;

    // Clear deleted_by_users on parent thread if recipient previously hid it (matches PAAS clear_deleted_status)
    if (targetThreadId > 0) {
      await pool.query(`UPDATE ${msgTbl} SET deleted_by_users = '' WHERE id = ?`, [targetThreadId]);
    }

    const [senderRows] = await pool.query<RowDataPacket[]>(
      `SELECT CONCAT(first_name, ' ', last_name) AS name, image FROM ${usrTbl} WHERE id = ? LIMIT 1`,
      [fromUserId]
    );
    const senderName = String(senderRows[0]?.name || '').trim() || `User #${fromUserId}`;
    const senderAvatar = resolveCiFile(senderRows[0]?.image, 'profile_images');

    const messagePayload = {
      id: newId,
      thread_id: parentThreadId,
      from_user_id: fromUserId,
      to_user_id: toUserId,
      sender_name: senderName,
      sender_avatar: senderAvatar?.thumbnailUrl || null,
      subject,
      message: finalMessage,
      status: 'unread',
      is_mine: true,
      attachments: parseSerializedFiles(serializedFiles),
      created_at: new Date().toISOString(),
    };

    // 1. Trigger PAAS 1-on-1 chat Pusher channel (`user_{to}_message_id_{thread}_channel` -> `rise-chat-event`)
    pusherService
      .triggerDirectMessage(toUserId, parentThreadId, {
        ...messagePayload,
        is_mine: false,
      })
      .catch(() => {});

    // 2. Trigger personal notification channel (`user_{to}_channel` -> `rise-pusher-event`) for instant mobile OS notification & badge
    pusherService
      .notifyUsers([toUserId], {
        title: `Pesan Baru • ${senderName}`,
        message: finalMessage,
        thread_id: parentThreadId,
        from_user_id: fromUserId,
        type: 'direct_message',
      })
      .catch(() => {});

    // 3. Log into permana_notifications (100% compatible with PAAS log_notification)
    try {
      const eventName = targetThreadId > 0 ? 'message_reply_sent' : 'new_message_sent';
      await pool.query(
        `INSERT INTO ${table('notifications')}
         (user_id, description, created_at, notify_to, read_by, event, actual_message_id, parent_message_id, deleted)
         VALUES (?, ?, UTC_TIMESTAMP(), ?, '', ?, ?, ?, 0)`,
        [fromUserId, finalMessage, String(toUserId), eventName, newId, parentThreadId]
      );
    } catch {
      // Ignore if optional notification columns differ
    }

    return messagePayload;
  }
}

export const messageService = new MessageService();
