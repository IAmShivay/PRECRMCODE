import { Router, Response } from 'express';
import { usersApi, workspacesApi, workspaceMembersApi } from '../services/api.js';
import { User, Workspace, WorkspaceMember, ApiResponse, SearchUsersBody, AuthenticatedRequest } from '../types/index.js';
import { authMiddleware } from '../middleware/auth.js';
import { isSuperAdminEmail, isVerifiedSuperAdmin } from '../utils/authHelpers.js';
import { verifyWorkspaceAdmin } from '../utils/workspaceHelpers.js';
import { validate, updateUserSchema } from '../utils/validation.js';

const router: Router = Router();

function publicUser(user: User): User {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    created_at: user.created_at,
    accepted_terms: user.accepted_terms,
    accepted_terms_at: user.accepted_terms_at,
  };
}

function publicUsersResponse(response: ApiResponse<User[]>): ApiResponse<User[]> {
  return {
    ...response,
    data: Array.isArray(response.data)
      ? response.data.map(publicUser)
      : response.data ? [publicUser(response.data)] : undefined,
  };
}

function toArray<T>(data: T | T[] | undefined | null): T[] {
  if (Array.isArray(data)) return data;
  return data ? [data] : [];
}

async function getWorkspaceMemberUserIds(workspaceId: number): Promise<Set<number>> {
  const userIds = new Set<number>();
  const [wsRes, membersRes] = await Promise.all([
    workspacesApi.getWorkspaceById(workspaceId, true) as Promise<ApiResponse<Workspace>>,
    workspaceMembersApi.getWorkspaceMembers({
      workspace_id: workspaceId,
      limit: 10000,
      bypassCache: true,
    }) as Promise<ApiResponse<WorkspaceMember[]>>,
  ]);

  if (wsRes.status === 'success' && wsRes.data) {
    const ws = toArray(wsRes.data)[0];
    const ownerId = Number(ws?.owner_id || 0);
    if (Number.isSafeInteger(ownerId) && ownerId > 0) userIds.add(ownerId);
  }

  if (membersRes.status === 'success' && membersRes.data) {
    for (const member of toArray(membersRes.data)) {
      if (Number(member.workspace_id) !== workspaceId) continue;
      const memberUserId = Number(member.user_id || 0);
      if (Number.isSafeInteger(memberUserId) && memberUserId > 0) userIds.add(memberUserId);
    }
  }

  return userIds;
}

router.get('/', authMiddleware, async (req: AuthenticatedRequest, res: Response<ApiResponse<User[]>>): Promise<void> => {
  try {
    const callerId = Number(req.user?.id || 0);
    if (!Number.isSafeInteger(callerId) || callerId <= 0) {
      res.status(401).json({ status: 'error', message: 'Authentication required' });
      return;
    }

    const workspaceIdRaw = req.query?.workspace_id;
    if (workspaceIdRaw !== undefined && String(workspaceIdRaw).trim() !== '') {
      const workspaceId = Number(workspaceIdRaw);
      if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
        res.status(400).json({ status: 'error', message: 'Invalid workspace_id' });
        return;
      }

      const allowed =
        (await verifyWorkspaceAdmin(callerId, workspaceId)) ||
        (await isVerifiedSuperAdmin(callerId));
      if (!allowed) {
        res.status(403).json({ status: 'error', message: 'Admin privileges required' });
        return;
      }

      const memberUserIds = await getWorkspaceMemberUserIds(workspaceId);
      const userResponses = await Promise.all(
        Array.from(memberUserIds).map((uid) =>
          (usersApi.getUserById(uid) as Promise<ApiResponse<User>>).catch(() => null)
        )
      );
      const users: User[] = [];
      for (const userRes of userResponses) {
        if (userRes?.status === 'success' && userRes.data) {
          const record = toArray(userRes.data)[0];
          if (record) users.push(publicUser(record));
        }
      }
      res.json({ status: 'success', data: users });
      return;
    }

    if (await isVerifiedSuperAdmin(callerId)) {
      const response: ApiResponse<User[]> = await usersApi.getUsers();
      res.json(publicUsersResponse(response));
      return;
    }

    // Regular users may only list their own profile unless querying an admin-managed workspace.
    const selfRes = (await usersApi.getUserById(callerId)) as ApiResponse<User>;
    const selfUser = selfRes.status === 'success' ? toArray(selfRes.data)[0] : undefined;
    res.json({ status: 'success', data: selfUser ? [publicUser(selfUser)] : [] });
  } catch (error) {
    console.error('Error in GET /api/users:', error);
    res.status(500).json({ status: 'error', message: 'Failed to load users' });
  }
});

router.get('/:id', authMiddleware, async (req: AuthenticatedRequest<{ id: string }>, res: Response<ApiResponse<User>>): Promise<void> => {
  try {
    const callerId = Number(req.user?.id || 0);
    const targetId = Number(req.params.id);
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      res.status(400).json({ status: 'error', message: 'Invalid user ID' });
      return;
    }

    let allowed = targetId === callerId || (await isVerifiedSuperAdmin(callerId));
    if (!allowed) {
      const workspaceIdRaw = req.query?.workspace_id;
      if (workspaceIdRaw !== undefined && String(workspaceIdRaw).trim() !== '') {
        const workspaceId = Number(workspaceIdRaw);
        if (Number.isSafeInteger(workspaceId) && workspaceId > 0) {
          const isAdmin = await verifyWorkspaceAdmin(callerId, workspaceId);
          if (isAdmin) {
            const memberUserIds = await getWorkspaceMemberUserIds(workspaceId);
            allowed = memberUserIds.has(targetId);
          }
        }
      }
    }

    if (!allowed) {
      res.status(403).json({ status: 'error', message: 'Access denied' });
      return;
    }

    const response = (await usersApi.getUserById(targetId)) as ApiResponse<User>;
    const user = toArray(response.data)[0];
    res.json({ ...response, data: user ? publicUser(user) : undefined });
  } catch (error) {
    console.error('Error in GET /api/users/:id:', error);
    res.status(500).json({ status: 'error', message: 'Failed to load user' });
  }
});

router.put(
  '/:id',
  authMiddleware,
  validate(updateUserSchema),
  async (
    req: AuthenticatedRequest<
      { id: string },
      {},
      Partial<Pick<User, 'name' | 'email' | 'accepted_terms' | 'accepted_terms_at'>>
    >,
    res: Response<ApiResponse<User>>
  ): Promise<void> => {
  try {
    const { id } = req.params;
    const userId = Number(req.user?.id || 0);
    const targetUserId = Number(id);

    if (!userId || userId !== targetUserId) {
      res.status(403).json({ status: 'error', message: 'Cannot update another user' });
      return;
    }

    const nameRaw = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const emailRaw = typeof req.body?.email === 'string' ? req.body.email : undefined;
    const acceptedTermsRaw =
      typeof req.body?.accepted_terms === 'number' || typeof req.body?.accepted_terms === 'string'
        ? Number(req.body.accepted_terms)
        : undefined;
    const acceptedTermsAtRaw =
      typeof req.body?.accepted_terms_at === 'string' ? req.body.accepted_terms_at : undefined;

    const nextName = nameRaw !== undefined ? nameRaw.trim() : undefined;
    const nextEmail = emailRaw !== undefined ? emailRaw.toLowerCase().trim() : undefined;
    const nextAcceptedTerms = acceptedTermsRaw !== undefined ? Number(acceptedTermsRaw) : undefined;
    const nextAcceptedTermsAt =
      acceptedTermsAtRaw !== undefined ? acceptedTermsAtRaw.trim() : undefined;

    if (nextName !== undefined && !nextName) {
      res.status(400).json({ status: 'error', message: 'Name cannot be empty' });
      return;
    }

    if (nextEmail !== undefined) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(nextEmail)) {
        res.status(400).json({ status: 'error', message: 'Invalid email format' });
        return;
      }

      if (isSuperAdminEmail(nextEmail) && !(await isVerifiedSuperAdmin(userId))) {
        res.status(403).json({ status: 'error', message: 'This email address is reserved' });
        return;
      }

      const existing = await usersApi.searchUserByEmail?.(nextEmail) as ApiResponse<User[]> | undefined;
      if (existing && existing.status === 'success' && Array.isArray(existing.data)) {
        const conflict = existing.data.find((u) => Number(u.id) !== targetUserId);
        if (conflict) {
          res.status(409).json({ status: 'error', message: 'An account with this email already exists' });
          return;
        }
      }
    }

    const payload: Partial<User> = {};
    if (nextName !== undefined) payload.name = nextName;
    if (nextEmail !== undefined) payload.email = nextEmail;
    if (nextAcceptedTerms !== undefined) {
      if (nextAcceptedTerms !== 0 && nextAcceptedTerms !== 1) {
        res.status(400).json({ status: 'error', message: 'accepted_terms must be 0 or 1' });
        return;
      }

      if (nextAcceptedTerms === 1 && !nextAcceptedTermsAt) {
        res.status(400).json({ status: 'error', message: 'accepted_terms_at is required' });
        return;
      }

      payload.accepted_terms = nextAcceptedTerms;
      if (nextAcceptedTermsAt !== undefined) {
        payload.accepted_terms_at = nextAcceptedTermsAt;
      }
    } else if (nextAcceptedTermsAt !== undefined) {
      res.status(400).json({ status: 'error', message: 'accepted_terms is required' });
      return;
    }

    if (Object.keys(payload).length === 0) {
      const current = await usersApi.getUserById(targetUserId) as ApiResponse<User>;
      const user = toArray(current.data)[0];
      res.json({ ...current, data: user ? publicUser(user) : undefined });
      return;
    }

    const updateResponse = await usersApi.updateUser(targetUserId, payload) as ApiResponse<any>;
    if (updateResponse.status !== 'success') {
      res.status(500).json({ status: 'error', message: updateResponse.message || 'Failed to update user' });
      return;
    }

    const refreshed = await usersApi.getUserById(targetUserId) as ApiResponse<User>;
    if (refreshed.status !== 'success' || !refreshed.data) {
      res.status(500).json({ status: 'error', message: 'Failed to load updated user' });
      return;
    }

    const updatedUser: User = publicUser(toArray(refreshed.data)[0] as User);
    if (!updatedUser.created_at) {
      updatedUser.created_at = new Date().toISOString();
    }

    res.json({ status: 'success', data: updatedUser });
  } catch (error) {
    console.error('Error in PUT /api/users/:id:', error);
    res.status(500).json({ status: 'error', message: 'Failed to update user' });
  }
}
);

router.post('/search', authMiddleware, async (req: AuthenticatedRequest<{}, {}, SearchUsersBody & { workspace_id?: number }>, res: Response<ApiResponse<User[]>>): Promise<void> => {
  try {
    const callerId = Number(req.user?.id || 0);
    const { email, workspace_id: workspaceIdRaw } = req.body || {};
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      res.status(400).json({ status: 'error', message: 'A valid email is required for user search' });
      return;
    }

    const callerRes = (await usersApi.getUserById(callerId)) as ApiResponse<User>;
    const callerUser = callerRes.status === 'success' ? toArray(callerRes.data)[0] : undefined;
    const isSelfSearch = String(callerUser?.email || '').trim().toLowerCase() === normalizedEmail;
    const isSuper = await isVerifiedSuperAdmin(callerId);

    if (isSelfSearch || isSuper) {
      const searchResponse = (await usersApi.searchUserByEmail?.(normalizedEmail)) as ApiResponse<User[]> | undefined;
      if (searchResponse) {
        res.json(publicUsersResponse(searchResponse));
        return;
      }
      const usersResponse = (await usersApi.getUsers()) as ApiResponse<User[]>;
      const filtered = toArray(usersResponse.data).filter(
        (u: User) => u.email && u.email.toLowerCase() === normalizedEmail
      );
      res.json({ status: 'success', data: filtered.map(publicUser) });
      return;
    }

    const workspaceId = Number(workspaceIdRaw || 0);
    if (Number.isSafeInteger(workspaceId) && workspaceId > 0) {
      const isAdmin = await verifyWorkspaceAdmin(callerId, workspaceId);
      if (!isAdmin) {
        res.status(403).json({ status: 'error', message: 'Access denied' });
        return;
      }
      const memberUserIds = await getWorkspaceMemberUserIds(workspaceId);
      const searchResponse = (await usersApi.searchUserByEmail?.(normalizedEmail)) as ApiResponse<User[]> | undefined;
      const matches = toArray(searchResponse?.data).filter((u) => memberUserIds.has(Number(u.id)));
      res.json({ status: 'success', data: matches.map(publicUser) });
      return;
    }

    res.status(403).json({ status: 'error', message: 'Access denied' });
  } catch (error) {
    console.error('Error in POST /api/users/search:', error);
    res.status(500).json({ status: 'error', message: 'Failed to search users' });
  }
});

export default router;
