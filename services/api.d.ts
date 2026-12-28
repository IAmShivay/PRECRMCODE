import type {
  ApiResponse,
  Lead,
  LeadStatus,
  LeadStatusCreateData,
  LeadActivity,
  CreateActivityBody,
  UpdateActivityBody,
  LeadCreateData,
  LeadUpdateData,
  CustomField,
  CustomFieldCreateData,
  CustomFieldValue,
  User,
  Workspace,
  WorkspaceMember,
  InviteMemberBody,
  UpdateMemberBody,
  WorkspaceInvitation,
  Notification,
  NotificationCreateData,
  NotificationUpdateData,
  Deal,
  DealCreateData,
  DealUpdateData,
  DealAssociation,
  DealAssociationCreateData,
  DealStageHistory,
} from '../types/index.js';

// Several tables (deals, pipelines, stage history, sources, webhook logs) store
// log-style rows — { workspace_id, lead_id, source, event_id, payload, status }
// — so write bodies accept either the semantic shape or a raw row.
export type Row = Record<string, unknown>;

export interface GetLeadsParams {
  workspace_id?: number;
  status_id?: number;
  page?: number;
  limit?: number;
  sort?: string;
  order?: string;
}

export interface SearchLeadsParams {
  workspace_id?: number;
  email?: string;
  name?: string;
  source_ref?: string;
}

export interface GetWebhookLogsParams {
  workspace_id?: number;
  lead_id?: number;
  source?: string;
  status?: string;
  event_id?: string;
  page?: number;
  limit?: number;
  includeTotal?: boolean;
  sort?: string;
  order?: string;
  only?: string;
  by?: string;
  cache?: 'default' | 'no-store' | 'no-cache';
  bypassCache?: boolean;
}

export interface GetWorkspacesParams {
  owner_id?: number;
  page?: number;
  limit?: number;
}

export interface GetWorkspaceMembersParams {
  bypassCache?: boolean;
  workspace_id?: number;
  user_id?: number;
  page?: number;
  limit?: number;
}

export interface GetNotificationsParams {
  workspace_id?: number;
  recipient_user_id?: number;
  read_at?: string | null;
  page?: number;
  limit?: number;
  sort?: string;
  order?: string;
  cache?: 'default' | 'no-store' | 'no-cache';
  bypassCache?: boolean;
}

export interface GetDealsParams {
  workspace_id?: number;
  pipeline_slug?: string;
  stage?: string;
  lead_id?: number;
  page?: number;
  limit?: number;
  sort?: string;
  order?: string;
}

export interface GetInvitationsParams {
  workspace_id?: number;
  status?: string;
  email?: string;
  token?: string;
  page?: number;
  limit?: number;
}

export interface GetAssociationsParams {
  workspace_id?: number;
  deal_id?: number;
  lead_id?: number;
  source_deal_id?: number;
  target_deal_id?: number;
  page?: number;
  limit?: number;
}

export const leadsApi: {
  getLeads(params?: GetLeadsParams): Promise<ApiResponse<Lead[]>>;
  getLeadById(id: number): Promise<ApiResponse<Lead>>;
  searchLeads(searchParams: SearchLeadsParams): Promise<ApiResponse<Lead[]>>;
  createLead(lead: LeadCreateData | Row): Promise<ApiResponse<Lead>>;
  updateLead(id: number, lead: LeadUpdateData | Row): Promise<ApiResponse<Lead>>;
  deleteLead(id: number): Promise<ApiResponse<unknown>>;
};

export const leadStatusesApi: {
  getStatuses(workspaceId?: number): Promise<ApiResponse<LeadStatus[]>>;
  getStatusById(id: number): Promise<ApiResponse<LeadStatus>>;
  createStatus(status: LeadStatusCreateData | Row): Promise<ApiResponse<LeadStatus>>;
  updateStatus(id: number, status: Partial<LeadStatusCreateData> | Row): Promise<ApiResponse<LeadStatus>>;
  deleteStatus(id: number): Promise<ApiResponse<unknown>>;
};

export const leadActivitiesApi: {
  getActivityById(id: number): Promise<ApiResponse<LeadActivity>>;
  getActivities(leadId: number): Promise<ApiResponse<LeadActivity[]>>;
  createActivity(activity: CreateActivityBody | Row): Promise<ApiResponse<LeadActivity>>;
  updateActivity(id: number, activity: UpdateActivityBody | Row): Promise<ApiResponse<LeadActivity>>;
  deleteActivity(id: number): Promise<ApiResponse<unknown>>;
};

export const customFieldsApi: {
  getCustomFields(workspaceId: number): Promise<ApiResponse<CustomField[]>>;
  createCustomField(field: CustomFieldCreateData | Row): Promise<ApiResponse<CustomField>>;
  updateCustomField(id: number, field: Partial<CustomFieldCreateData> | Row): Promise<ApiResponse<CustomField>>;
  deleteCustomField(id: number): Promise<ApiResponse<unknown>>;
};

export const customFieldValuesApi: {
  getCustomFieldValueById(id: number): Promise<ApiResponse<CustomFieldValue>>;
  getCustomFieldValues(leadId: number): Promise<ApiResponse<CustomFieldValue[]>>;
  createCustomFieldValue(value: Partial<CustomFieldValue> | Row): Promise<ApiResponse<CustomFieldValue>>;
  updateCustomFieldValue(id: number, value: Partial<CustomFieldValue> | Row): Promise<ApiResponse<CustomFieldValue>>;
  deleteCustomFieldValue(id: number): Promise<ApiResponse<unknown>>;
};

// The webhook_logs table holds heterogeneous payloads — rows are returned as
// `any` and callers narrow them based on the status filter they passed.
export const webhookLogsApi: {
  getWebhookLogs(params?: GetWebhookLogsParams): Promise<ApiResponse<any[]>>;
  createWebhookLog(log: Row): Promise<ApiResponse<any>>;
  updateWebhookLog(id: number, log: Row): Promise<ApiResponse<any>>;
  deleteWebhookLog(id: number): Promise<ApiResponse<unknown>>;
};

export const notificationsApi: {
  getNotifications(params?: GetNotificationsParams): Promise<ApiResponse<Notification[]>>;
  getNotificationById(id: number): Promise<ApiResponse<Notification>>;
  createNotification(notification: NotificationCreateData | Row): Promise<ApiResponse<Notification>>;
  updateNotification(id: number, notification: NotificationUpdateData | Row): Promise<ApiResponse<Notification>>;
  deleteNotification(id: number): Promise<ApiResponse<unknown>>;
};

export const usersApi: {
  getUsers(): Promise<ApiResponse<User[]>>;
  getUserById(id: number): Promise<ApiResponse<User>>;
  createUser(user: Partial<User> | Row): Promise<ApiResponse<User>>;
  updateUser(id: number, user: Partial<User> | Row): Promise<ApiResponse<User>>;
  searchUserByEmail(email: string): Promise<ApiResponse<User[]>>;
};

export const workspacesApi: {
  getWorkspaces(params?: GetWorkspacesParams): Promise<ApiResponse<Workspace[]>>;
  getWorkspaceById(id: number, bypassCache?: boolean): Promise<ApiResponse<Workspace>>;
  createWorkspace(workspace: Partial<Workspace> | Row): Promise<ApiResponse<Workspace>>;
  updateWorkspace(id: number, workspace: Partial<Workspace> | Row): Promise<ApiResponse<Workspace>>;
  deleteWorkspace(id: number): Promise<ApiResponse<unknown>>;
};

export const workspaceMembersApi: {
  getWorkspaceMembers(
    workspaceIdOrParams: number | GetWorkspaceMembersParams
  ): Promise<ApiResponse<WorkspaceMember[]>>;
  getWorkspaceMemberById(memberId: number): Promise<ApiResponse<WorkspaceMember>>;
  addWorkspaceMember(member: InviteMemberBody | Row): Promise<ApiResponse<WorkspaceMember>>;
  updateWorkspaceMember(memberId: number, member: Partial<UpdateMemberBody> | Row): Promise<ApiResponse<WorkspaceMember>>;
  deleteWorkspaceMember(memberId: number): Promise<ApiResponse<unknown>>;
};

export const workspaceInvitationsApi: {
  getInvitations(params?: GetInvitationsParams): Promise<ApiResponse<WorkspaceInvitation[]>>;
  getInvitationById(id: number): Promise<ApiResponse<WorkspaceInvitation>>;
  createInvitation(invitation: Partial<WorkspaceInvitation> | Row): Promise<ApiResponse<WorkspaceInvitation>>;
  updateInvitation(id: number, invitation: Partial<WorkspaceInvitation> | Row): Promise<ApiResponse<WorkspaceInvitation>>;
  deleteInvitation(id: number): Promise<ApiResponse<unknown>>;
};

// Source registry rows are stored as status='source_registry' log rows and are
// shaped like the legacy Source interface, but payload contents vary by source
// type — callers narrow after parsing `payload`.
export const sourcesApi: {
  getSources(workspaceId: number): Promise<ApiResponse<any[]>>;
  getSourceById(workspaceId: number, sourceId: string): Promise<ApiResponse<any>>;
  createSource(workspaceId: number, name: string): Promise<ApiResponse<any>>;
  updateSource(id: number, source: Row): Promise<ApiResponse<any>>;
  deleteSource(workspaceId: number, sourceId: string): Promise<ApiResponse<unknown>>;
};

export const dealsApi: {
  getDeals(params?: GetDealsParams): Promise<ApiResponse<Deal[]>>;
  getDealById(id: number): Promise<ApiResponse<Deal>>;
  createDeal(deal: DealCreateData | Row): Promise<ApiResponse<Deal>>;
  updateDeal(id: number, deal: DealUpdateData | Row): Promise<ApiResponse<Deal>>;
  deleteDeal(id: number): Promise<ApiResponse<unknown>>;
};

// Pipelines are stored as log-style rows — see `Row` note above.
export const dealPipelinesApi: {
  getPipelines(params?: { workspace_id?: number; page?: number; limit?: number }): Promise<ApiResponse<any[]>>;
  createPipeline(pipeline: Row): Promise<ApiResponse<any>>;
  updatePipeline(id: number, pipeline: Row): Promise<ApiResponse<any>>;
  deletePipeline(id: number): Promise<ApiResponse<unknown>>;
};

export const dealStageHistoryApi: {
  createStageHistory(entry: Partial<DealStageHistory> | Row): Promise<ApiResponse<DealStageHistory>>;
};

export const dealAssociationsApi: {
  getAssociations(params?: GetAssociationsParams): Promise<ApiResponse<DealAssociation[]>>;
  getAssociationById(id: number): Promise<ApiResponse<DealAssociation>>;
  createAssociation(association: DealAssociationCreateData | Row): Promise<ApiResponse<DealAssociation>>;
  deleteAssociation(id: number): Promise<ApiResponse<unknown>>;
};

export interface TableApi<T = Row> {
  list(filters?: Record<string, string | number | boolean | null | undefined>, options?: { fresh?: boolean }): Promise<ApiResponse<T[]>>;
  get(id: number): Promise<ApiResponse<T>>;
  create(row: Partial<T> | Row): Promise<ApiResponse<T>>;
  update(id: number, row: Partial<T> | Row): Promise<ApiResponse<T>>;
  remove(id: number): Promise<ApiResponse<unknown>>;
}

export const automationsApi: TableApi;
export const automationRunsApi: TableApi;
export const tasksApi: TableApi;
export const botsApi: TableApi;
export const botRunsApi: TableApi;
