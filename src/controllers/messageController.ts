import { Response } from 'express';
import { AuthenticatedRequest } from '../types/index.js';
import { messageService } from '../services/messageService.js';
import { sendSuccess, sendError } from '../utils/response.js';

export class MessageController {
  async getConversations(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const limit = Number(req.query.limit || 40);
      const data = await messageService.getConversations(userId, limit);
      sendSuccess(res, data, 'Conversations retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat daftar percakapan', error.statusCode || 500);
    }
  }

  async getUnreadCount(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const unread_count = await messageService.getUnreadCount(userId);
      sendSuccess(res, { unread_count }, 'Unread count retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat jumlah pesan belum dibaca', 500);
    }
  }

  async getRecipients(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const userType = req.user!.user_type || 'staff';
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const recipients = await messageService.getRecipients(userId, userType, search);
      sendSuccess(res, recipients, 'Recipients retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat daftar pengguna', 500);
    }
  }

  async getOnlineUsers(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const userType = req.user!.user_type || 'staff';
      const onlineUsers = await messageService.getOnlineUsers(userId, userType);
      sendSuccess(res, onlineUsers, 'Online users retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat daftar pengguna aktif', 500);
    }
  }

  async getThreadMessages(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const threadId = Number(req.params.threadId);
      if (!threadId) {
        sendError(res, 'ID percakapan tidak valid', 400);
        return;
      }
      const limit = Number(req.query.limit || 80);
      const data = await messageService.getThreadMessages(threadId, userId, limit);
      sendSuccess(res, data, 'Thread messages retrieved');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat isi percakapan', error.statusCode || 500);
    }
  }

  async sendMessage(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const fromUserId = req.user!.id;
      const threadId = req.params.threadId
        ? Number(req.params.threadId)
        : req.body.thread_id
        ? Number(req.body.thread_id)
        : undefined;
      const toUserId = req.body.to_user_id ? Number(req.body.to_user_id) : undefined;
      const subject = typeof req.body.subject === 'string' ? req.body.subject : undefined;
      const message = typeof req.body.message === 'string' ? req.body.message : undefined;

      const sent = await messageService.sendMessage({
        fromUserId,
        toUserId,
        threadId,
        subject,
        message,
        file: req.file,
      });

      sendSuccess(res, sent, 'Pesan berhasil dikirim', 201);
    } catch (error: any) {
      sendError(res, error.message || 'Gagal mengirim pesan', error.statusCode || 500);
    }
  }

  async markThreadRead(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const threadId = Number(req.params.threadId);
      if (!threadId) {
        sendError(res, 'ID percakapan tidak valid', 400);
        return;
      }
      await messageService.markThreadAsRead(threadId, userId);
      sendSuccess(res, { thread_id: threadId }, 'Percakapan ditandai sudah dibaca');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal menandai percakapan dibaca', 500);
    }
  }
}

export const messageController = new MessageController();
