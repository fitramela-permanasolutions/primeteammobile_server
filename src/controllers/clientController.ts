import { Response } from 'express';
import { AuthenticatedRequest } from '../types/index.js';
import { clientService } from '../services/clientService.js';
import { sendSuccess, sendError } from '../utils/response.js';

export class ClientController {
  async getClients(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        sendError(res, 'Unauthorized', 401);
        return;
      }
      const clients = await clientService.getClients(req.user);
      sendSuccess(res, clients, 'Daftar Bidang / Client berhasil dimuat');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat daftar Bidang / Client', error.statusCode || 500);
    }
  }

  async getClientById(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        sendError(res, 'Unauthorized', 401);
        return;
      }
      const clientId = parseInt(req.params.id, 10);
      if (isNaN(clientId)) {
        sendError(res, 'ID Bidang / Client tidak valid', 400);
        return;
      }
      const detail = await clientService.getClientById(clientId, req.user);
      sendSuccess(res, detail, 'Detail Bidang / Client berhasil dimuat');
    } catch (error: any) {
      sendError(res, error.message || 'Gagal memuat detail Bidang / Client', error.statusCode || 404);
    }
  }
}

export const clientController = new ClientController();
