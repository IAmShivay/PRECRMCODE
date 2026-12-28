import { Router, Response, NextFunction } from 'express';
import { webhookLogsApi, customFieldsApi, leadsApi } from '../services/api.js';
import { authMiddleware } from '../middleware/auth.js';
import { isVerifiedSuperAdmin } from '../utils/authHelpers.js';
import { ApiResponse, AuthenticatedRequest, AuthErrorResponse } from '../types/index.js';

const router: Router = Router();

interface DatabaseDebugResponse {
  status: string;
  database: string;
  can_read_leads?: boolean;
  error?: string;
}

interface WebhookLogsDebugResponse {
  status: string;
  workspace_id: string;
  logs_count: number;
  logs: any[];
  error?: string;
}

interface CustomFieldsDebugResponse {
  status: string;
  workspace_id: string;
  custom_fields_count: number;
  custom_fields?: any[];
  error?: string;
}

// Every debug endpoint requires a verified super-admin. A public liveness probe
// lives at GET /api/health outside this router.
async function requireVerifiedSuperAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!(await isVerifiedSuperAdmin(req.user?.id))) {
      res.status(403).json({
        success: false,
        status: 'error',
        error: 'Super admin privileges required',
      });
      return;
    }
    next();
  } catch {
    res.status(503).json({
      success: false,
      status: 'error',
      error: 'Unable to verify super admin privileges',
    });
  }
}

router.use(authMiddleware, requireVerifiedSuperAdmin);

router.get(
  '/database',
  async (
    _req: AuthenticatedRequest,
    res: Response<DatabaseDebugResponse | AuthErrorResponse>
  ): Promise<void> => {
    try {
      const response = await leadsApi.getLeads({ limit: 1 }) as ApiResponse<any[]>;
      const responseData: DatabaseDebugResponse = {
        status: 'ok',
        database: 'connected',
        can_read_leads: response.status === 'success',
      };
      res.json(responseData);
    } catch (error: any) {
      console.error('Error in GET /api/debug/database:', error);
      const errorResponse: DatabaseDebugResponse = {
        status: 'error',
        error: 'Database connectivity check failed',
        database: 'disconnected',
      };
      res.status(500).json(errorResponse);
    }
  }
);

router.get(
  '/webhook-logs/:workspaceId',
  async (
    req: AuthenticatedRequest<{ workspaceId: string }>,
    res: Response<WebhookLogsDebugResponse | AuthErrorResponse>
  ): Promise<void> => {
    try {
      const { workspaceId } = req.params;
      const response = (await webhookLogsApi.getWebhookLogs({
        workspace_id: Number(workspaceId),
        limit: 10,
      })) as ApiResponse<any[]>;

      const responseData: WebhookLogsDebugResponse =
        response.status === 'success'
          ? {
              status: 'success',
              workspace_id: workspaceId,
              logs_count: response.data?.length || 0,
              logs: (response.data || []).map((log) => ({
                ...log,
                event_id: log.event_id ? '[redacted]' : null,
                payload: '[redacted]',
                error: log.error ? '[redacted]' : null,
              })),
            }
          : {
              status: 'success',
              workspace_id: workspaceId,
              logs_count: 0,
              logs: [],
            };
      res.json(responseData);
    } catch (error: any) {
      console.error('Error in GET /api/debug/webhook-logs:', error);
      const errorResponse: WebhookLogsDebugResponse = {
        status: 'error',
        error: 'Failed to load webhook logs',
        workspace_id: req.params.workspaceId,
        logs_count: 0,
        logs: [],
      };
      res.status(500).json(errorResponse);
    }
  }
);

router.get(
  '/custom-fields/:workspaceId',
  async (
    req: AuthenticatedRequest<{ workspaceId: string }>,
    res: Response<CustomFieldsDebugResponse | AuthErrorResponse>
  ): Promise<void> => {
  try {
    const { workspaceId } = req.params;
    const response = await customFieldsApi.getCustomFields(Number(workspaceId)) as ApiResponse<any[]>;

    const responseData: CustomFieldsDebugResponse = response.status === 'success'
      ? {
          status: 'success',
          workspace_id: workspaceId,
          custom_fields_count: response.data?.length || 0,
          custom_fields: response.data || [],
        }
      : {
          status: 'error',
          workspace_id: workspaceId,
          custom_fields_count: 0,
          error: 'Failed to load custom fields',
        };
    res.json(responseData);
  } catch (error: any) {
    console.error('Error in GET /api/debug/custom-fields:', error);
    const errorResponse: CustomFieldsDebugResponse = {
      status: 'error',
      workspace_id: req.params.workspaceId,
      custom_fields_count: 0,
      error: 'Failed to load custom fields',
    };
    res.status(500).json(errorResponse);
  }
});

export default router;
