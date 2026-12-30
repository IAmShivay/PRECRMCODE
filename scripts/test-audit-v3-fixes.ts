// node --import tsx scripts/test-audit-v3-fixes.ts
// Isolated in-memory test suite verifying all 11 audit-v3 issues and regressions.
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';

process.env.JWT_SECRET = 'audit-v3-test-secret';
process.env.API_KEY = 'audit-v3-test-key';
process.env.API_CACHE_TTL_MS = '0';

const { isNcbWriteSuccess } = await import('../utils/ncbResponse.js');
const {
  parseMultiSelectValue,
  serializeMultiSelectValue,
  formatMultiSelectValue,
  normalizeCustomFieldValue,
  dedupeCustomFieldValueRows,
  extractCustomFieldValuesFromPayload,
} = await import('../lib/customFields.js');
const api = await import('../services/api.js');
const { upsertCustomFieldValuesForLead } = await import('../utils/customFieldValueStore.js');
const { invitationHelpers } = await import('../routes/invitationRoutes.js');
const { signup } = await import('../routes/authRoutes.js');
const { default: workspacesRoutes } = await import('../routes/workspacesRoutes.js');
const { default: leadsRoutes } = await import('../routes/leadsRoutes.js');
const { default: sourcesRoutes } = await import('../routes/sourcesRoutes.js');
const { default: customFieldsRoutes } = await import('../routes/customFieldsRoutes.js');
const { default: leadActivitiesRoutes } = await import('../routes/leadActivitiesRoutes.js');
const { default: dealsRoutes } = await import('../routes/dealsRoutes.js');
const { default: debugRoutes } = await import('../routes/debugRoutes.js');
const { webhookMiddleware } = await import('../middleware/webhook.js');
const { createDealRecord, DealValidationError } = await import('../services/deals.js');
const { ensureDealForLead } = await import('../services/webFormDeals.js');
const { executeCrmTool } = await import('../services/mcp/toolRegistry.js');
const { assertSafePublicHttpsUrl } = await import('../services/leadAutoReplyEmail.js');

const ok = (data: any, extra: Record<string, any> = {}): any => ({ status: 'success', data, ...extra });

// ----- 1) Pure unit tests: NCB classifier (2.1) -----
assert.equal(isNcbWriteSuccess({ status: 'success' }), true);
assert.equal(isNcbWriteSuccess({ status: 'failed', message: 'Record updated successfully' }, 'update'), true);
assert.equal(isNcbWriteSuccess({ status: 'failed', error: 'Record created successfully' }, 'create'), true);
assert.equal(isNcbWriteSuccess({ status: 'failed', message: 'Record deleted successfully' }, 'delete'), true);
assert.equal(isNcbWriteSuccess({ status: 'failed', message: 'Record created successfully' }, 'update'), false);
assert.equal(isNcbWriteSuccess({ status: 'failed', message: 'Database constraint error' }, 'update'), false);
assert.equal(isNcbWriteSuccess({ status: 'error', message: 'Record updated successfully' }, 'update'), false);
assert.equal(isNcbWriteSuccess(null), false);

// ----- 2) Pure unit tests: Custom fields serialization & dedupe (2.2) -----
assert.deepEqual(parseMultiSelectValue('["Sales, Marketing","Ops","Sales, Marketing"]'), [
  'Sales, Marketing',
  'Ops',
]);
assert.equal(serializeMultiSelectValue(['Sales, Marketing', 'Ops', 'Ops']), '["Sales, Marketing","Ops"]');
assert.deepEqual(parseMultiSelectValue('Legacy A, Legacy B, Legacy A'), ['Legacy A', 'Legacy B']);
assert.equal(
  formatMultiSelectValue([{ value: '["Sales, Marketing","Ops"]' }, { value: 'Ops' }, { value: 'Legal' }]),
  'Sales, Marketing, Ops, Legal'
);
assert.equal(normalizeCustomFieldValue({ field_type: 'number' }, 'abc').ok, false);
assert.deepEqual(normalizeCustomFieldValue({ field_type: 'number' }, '42'), {
  ok: true,
  value: '42',
  shouldSave: true,
});
assert.deepEqual(normalizeCustomFieldValue({ field_type: 'checkbox' }, true), {
  ok: true,
  value: '1',
  shouldSave: true,
});
assert.deepEqual(
  normalizeCustomFieldValue({ field_type: 'multiselect' }, ['Alpha, Beta', 'Gamma', 'Alpha, Beta']),
  { ok: true, value: '["Alpha, Beta","Gamma"]', shouldSave: true }
);
const fieldsMeta = new Map([
  [10, { field_type: 'multiselect' }],
  [11, { field_type: 'text' }],
]);
const dedupedRows = dedupeCustomFieldValueRows(
  [
    { id: 2, field_id: 10, value: '["A, B","C"]' },
    { id: 5, field_id: 10, value: 'C, D' },
    { id: 3, field_id: 11, value: 'first' },
    { id: 9, field_id: 11, value: 'second' },
  ],
  fieldsMeta
);
assert.equal(dedupedRows.length, 2);
assert.equal(dedupedRows.find((r) => r.field_id === 10)?.value, '["A, B","C","D"]');
assert.equal(dedupedRows.find((r) => r.field_id === 11)?.value, 'first');

const extracted = extractCustomFieldValuesFromPayload(
  { interests: ['Sales, Marketing', 'Ops'], count: '7', invalid_num: 'nope', active: true },
  [
    { id: 10, slug: 'interests', label: 'Interests', field_type: 'multiselect' },
    { id: 11, slug: 'count', label: 'Count', field_type: 'number' },
    { id: 12, slug: 'invalid_num', label: 'Invalid Num', field_type: 'number' },
    { id: 13, slug: 'active', label: 'Active', field_type: 'checkbox' },
  ]
);
assert.deepEqual(
  extracted.map((e) => ({ id: e.field_id, value: e.value })),
  [
    { id: 10, value: '["Sales, Marketing","Ops"]' },
    { id: 11, value: '7' },
    { id: 13, value: '1' },
  ]
);

// ----- 3) SSRF IPv6 deny-list check (2.6) -----
await assert.rejects(() => assertSafePublicHttpsUrl('https://[64:ff9b::127.0.0.1]/file.pdf'));
await assert.rejects(() => assertSafePublicHttpsUrl('https://[2002:7f00:0001::]/file.pdf'));
await assert.rejects(() => assertSafePublicHttpsUrl('https://[2001:0000::1]/file.pdf'));

// ----- In-memory database fixtures for integration checks -----
const workspaceId = 7;
const users = [
  { id: 1, name: 'Owner', email: 'owner@example.test', is_super_admin: 0 },
  { id: 2, name: 'Admin', email: 'admin@example.test', is_super_admin: 0 },
  { id: 3, name: 'Member Edit', email: 'member-edit@example.test', is_super_admin: 0 },
  { id: 4, name: 'Other Member', email: 'other@example.test', is_super_admin: 0 },
  { id: 5, name: 'Manager', email: 'manager@example.test', is_super_admin: 0 },
  { id: 6, name: 'Viewer', email: 'viewer@example.test', is_super_admin: 0 },
  { id: 7, name: 'Member View Reply', email: 'member-view@example.test', is_super_admin: 0 },
  { id: 8, name: 'Member None', email: 'member-none@example.test', is_super_admin: 0 },
];
const members = [
  { id: 101, workspace_id: workspaceId, user_id: 2, role: 'admin' },
  { id: 102, workspace_id: workspaceId, user_id: 3, role: 'member' },
  { id: 103, workspace_id: workspaceId, user_id: 4, role: 'member' },
  { id: 104, workspace_id: workspaceId, user_id: 5, role: 'manager' },
  { id: 105, workspace_id: workspaceId, user_id: 6, role: 'viewer' },
  { id: 106, workspace_id: workspaceId, user_id: 7, role: 'member' },
  { id: 107, workspace_id: workspaceId, user_id: 8, role: 'member' },
];
const memberPermLogs = [
  {
    id: 5001,
    workspace_id: workspaceId,
    lead_id: 0,
    status: 'member_perms',
    source: 'member_perms',
    event_id: 'perm_102',
    payload: JSON.stringify({
      member_id: 102,
      user_id: 3,
      permissions: { deals: 'edit', deals_scope: 'assigned_only', pipelines: 'all', conversations: 'reply' },
    }),
  },
  {
    id: 5002,
    workspace_id: workspaceId,
    lead_id: 0,
    status: 'member_perms',
    source: 'member_perms',
    event_id: 'perm_106',
    payload: JSON.stringify({
      member_id: 106,
      user_id: 7,
      permissions: { deals: 'view', deals_scope: 'assigned_only', pipelines: 'all', conversations: 'reply' },
    }),
  },
  {
    id: 5003,
    workspace_id: workspaceId,
    lead_id: 0,
    status: 'member_perms',
    source: 'member_perms',
    event_id: 'perm_107',
    payload: JSON.stringify({
      member_id: 107,
      user_id: 8,
      permissions: { deals: 'none', deals_scope: 'assigned_only', pipelines: 'all', conversations: 'view' },
    }),
  },
];

const leads: any[] = [
  { id: 70, workspace_id: workspaceId, user_id: 3, name: 'Assigned To 3', email: 'l70@example.test', deleted_at: null },
  { id: 71, workspace_id: workspaceId, user_id: 4, name: 'Assigned To 4', email: 'l71@example.test', deleted_at: null },
  { id: 72, workspace_id: workspaceId, user_id: null, name: 'Unassigned', email: 'l72@example.test', deleted_at: null },
  { id: 73, workspace_id: workspaceId, user_id: 7, name: 'Assigned To 7', email: 'l73@example.test', deleted_at: null },
  { id: 74, workspace_id: workspaceId, user_id: 8, name: 'Assigned To 8', email: 'l74@example.test', deleted_at: null },
];
const activities: any[] = [
  { id: 201, lead_id: 70, workspace_id: workspaceId, user_id: 1, type: 'note', title: 'N70', description: 'D70' },
  { id: 202, lead_id: 71, workspace_id: workspaceId, user_id: 1, type: 'note', title: 'N71', description: 'D71' },
  { id: 203, lead_id: 72, workspace_id: workspaceId, user_id: 1, type: 'note', title: 'N72', description: 'D72' },
  { id: 204, lead_id: 73, workspace_id: workspaceId, user_id: 1, type: 'note', title: 'N73', description: 'D73' },
  { id: 205, lead_id: 74, workspace_id: workspaceId, user_id: 1, type: 'note', title: 'N74', description: 'D74' },
];
const customFields: any[] = [
  { id: 10, workspace_id: workspaceId, slug: 'tags', label: 'Tags', field_type: 'multiselect', is_active: 1 },
  { id: 11, workspace_id: workspaceId, slug: 'city', label: 'City', field_type: 'text', is_active: 1 },
];
let customFieldValues: any[] = [
  { id: 1, lead_id: 70, field_id: 10, value: '["Sales, Marketing","Ops"]' },
  { id: 2, lead_id: 70, field_id: 10, value: 'Ops, Legal' },
  { id: 3, lead_id: 70, field_id: 11, value: 'Delhi' },
  { id: 4, lead_id: 70, field_id: 11, value: 'Mumbai' },
];
let nextId = 9000;
let failMemberLookup: 'none' | 'throw' | 'error' = 'none';
let leadUpdateMode: 'ok' | 'ncb_quirk_success' | 'real_fail' = 'ok';
let sourceUpdateMode: 'ok' | 'ncb_quirk_success' = 'ok';
let inviteFallbackLogs = 0;
let webhookLogs: any[] = [
  ...memberPermLogs,
  {
    id: 6001,
    workspace_id: workspaceId,
    lead_id: 0,
    status: 'deal_stage_config',
    source: 'deal_stage_config',
    event_id: 'deal_stage_config',
    payload: JSON.stringify({
      stages: [
        { slug: 'new_lead', name: 'New Lead', color: '#000', counts_as_conversion: false, status_type: 'open' },
        { slug: 'won', name: 'Won', color: '#0a0', counts_as_conversion: true, status_type: 'won' },
      ],
      fields: [],
      required_documents: ['contract'],
    }),
  },
  {
    id: 6002,
    workspace_id: workspaceId,
    lead_id: 0,
    status: 'source_registry',
    source: 'Secret Form',
    event_id: 'src_secret_1',
    payload: JSON.stringify({ config: { isActive: true }, webhookSecret: 'top-secret-token' }),
  },
  {
    id: 6003,
    workspace_id: workspaceId,
    lead_id: 0,
    status: 'web_form_mapping',
    source: 'web_form_mapping',
    event_id: `wfm_${workspaceId}_src_secret_1`,
    payload: JSON.stringify({
      workspace_id: workspaceId,
      source_id: 'src_secret_1',
      enabled: true,
      pipeline_slug: 'default',
      stage: 'won',
      owner_user_id: 1,
      fields: {},
      deal_custom_fields: {},
    }),
  },
];
let createdSourceEntries = 0;

api.workspacesApi.getWorkspaceById = async (id: any) =>
  ok(Number(id) === workspaceId ? { id: workspaceId, name: 'Audit WS', owner_id: 1, currency: 'INR' } : null);
api.workspaceMembersApi.getWorkspaceMembers = async (params: any) => {
  if (failMemberLookup === 'throw') throw new Error('members db offline');
  if (failMemberLookup === 'error') return { status: 'error', message: 'members unavailable' };
  const list = members.filter((m) => {
    if (typeof params === 'number') return m.workspace_id === params;
    if (params.workspace_id && m.workspace_id !== Number(params.workspace_id)) return false;
    if (params.user_id && m.user_id !== Number(params.user_id)) return false;
    return true;
  });
  return ok(list);
};
api.usersApi.getUserById = async (id: any) => ok(users.find((u) => u.id === Number(id)) || null);
api.usersApi.searchUserByEmail = async (email: string) => ok(users.filter((u) => u.email === email));
api.workspaceInvitationsApi.createInvitation = async () => ({ status: 'failed', error: 'insert failed' });

api.leadsApi.getLeadById = async (id: any) => ok(leads.find((l) => l.id === Number(id)) || null);
api.leadsApi.getLeads = async () => ok(leads);
api.leadsApi.searchLeads = async () => ok([]);
api.leadsApi.createLead = async (body: any) => {
  const id = nextId++;
  leads.push({ id, ...body, deleted_at: null });
  return { status: 'failed', error: 'Record created successfully', id };
};
api.leadsApi.updateLead = async (id: any, body: any) => {
  if (leadUpdateMode === 'real_fail') return { status: 'failed', message: 'DB error' };
  const target = leads.find((l) => l.id === Number(id));
  if (target) Object.assign(target, body);
  if (leadUpdateMode === 'ncb_quirk_success') {
    return { status: 'failed', message: 'Record updated successfully' };
  }
  return ok(target);
};

api.leadActivitiesApi.getActivities = async (leadId: any) =>
  ok(activities.filter((a) => a.lead_id === Number(leadId)));
api.leadActivitiesApi.getActivityById = async (id: any) =>
  ok(activities.find((a) => a.id === Number(id)) || null);
api.leadActivitiesApi.createActivity = async (body: any) => {
  const row = { ...body, id: nextId++ };
  activities.push(row);
  return ok(row);
};
api.leadActivitiesApi.updateActivity = async (id: any, body: any) => {
  const row = activities.find((a) => a.id === Number(id));
  if (row) Object.assign(row, body);
  return ok(row);
};
api.leadActivitiesApi.deleteActivity = async (id: any) => {
  const idx = activities.findIndex((a) => a.id === Number(id));
  if (idx >= 0) activities.splice(idx, 1);
  return ok(null);
};

api.customFieldsApi.getCustomFields = async () => ok(customFields);
api.customFieldValuesApi.getCustomFieldValues = async (leadId: any) =>
  ok(customFieldValues.filter((v) => v.lead_id === Number(leadId)));
api.customFieldValuesApi.getCustomFieldValueById = async (id: any) =>
  ok(customFieldValues.find((v) => v.id === Number(id)) || null);
api.customFieldValuesApi.createCustomFieldValue = async (body: any) => {
  const row = { ...body, id: nextId++ };
  customFieldValues.push(row);
  return ok(row);
};
api.customFieldValuesApi.updateCustomFieldValue = async (id: any, body: any) => {
  const row = customFieldValues.find((v) => v.id === Number(id));
  if (row) Object.assign(row, body);
  return ok(row);
};
api.customFieldValuesApi.deleteCustomFieldValue = async (id: any) => {
  customFieldValues = customFieldValues.filter((v) => v.id !== Number(id));
  return ok(null);
};

api.webhookLogsApi.getWebhookLogs = async (params: any) => {
  const filtered = webhookLogs.filter((row) =>
    ['workspace_id', 'status', 'source', 'event_id'].every(
      (key) => params[key] === undefined || String(row[key]) === String(params[key])
    )
  );
  const page = Number(params.page || 1);
  const limit = Number(params.limit || 200);
  return ok(filtered.slice((page - 1) * limit, page * limit));
};
api.webhookLogsApi.createWebhookLog = async (body: any) => {
  if (body?.status === 'workspace_invitation') inviteFallbackLogs++;
  if (body?.status === 'source_registry') createdSourceEntries++;
  const row = { ...body, id: nextId++ };
  webhookLogs.push(row);
  return ok(row);
};
api.webhookLogsApi.updateWebhookLog = async (id: any, body: any) => {
  const row = webhookLogs.find((r) => r.id === Number(id));
  if (row) Object.assign(row, body);
  if (sourceUpdateMode === 'ncb_quirk_success' && body?.status === 'source_registry') {
    return { status: 'failed', message: 'Record updated successfully' };
  }
  return ok(row);
};
api.dealsApi.getDeals = async () => ok(webhookLogs.filter((r) => r.status === 'deal'));
api.dealsApi.createDeal = api.webhookLogsApi.createWebhookLog;
api.dealPipelinesApi.getPipelines = async () => ok([]);
api.leadStatusesApi.getStatuses = async () =>
  ok([{ id: 1, workspace_id: workspaceId, name: 'Pending', slug: 'pending', is_default: 1, is_active: 1 }]);

// ----- 4) Invite persistence (1.1) -----
await assert.rejects(() =>
  invitationHelpers.addInvitation({
    workspace_id: workspaceId,
    email: 'new@example.test',
    token: 'abc',
    expires_at: '2026-12-31 00:00:00',
  })
);
assert.equal(inviteFallbackLogs, 0, 'addInvitation must not fall back to webhook_logs on DB failure');

// ----- 5) Signup accepted_terms HTTP error fallback (1.4) -----
const makeRes = () => {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload: any) => {
    res.body = payload;
    return res;
  };
  return res;
};
const originalCreateUser = api.usersApi.createUser;
let createUserCalls: any[] = [];
api.usersApi.createUser = async (payload: any) => {
  createUserCalls.push(payload);
  if (createUserCalls.length === 1) {
    const err: any = new Error("Unknown column 'accepted_terms' in 'field list'");
    err.status = 400;
    throw err;
  }
  return { status: 'success', id: 777 };
};
const signupResFallback = makeRes();
await signup(
  {
    body: {
      name: 'New User',
      email: 'fallback@example.test',
      password: 'Password123!',
      accepted_terms: 1,
      accepted_terms_at: '2026-12-30T10:00:00Z',
    },
  } as any,
  signupResFallback
);
assert.equal(signupResFallback.statusCode, 201);
assert.equal(createUserCalls.length, 2);
assert.equal('accepted_terms' in createUserCalls[1], false);
assert.equal(signupResFallback.body.data.accepted_terms_persisted, false);
assert.equal('accepted_terms' in signupResFallback.body.data.user, false);
assert.equal('accepted_terms_at' in signupResFallback.body.data.user, false);

createUserCalls = [];
api.usersApi.createUser = async (payload: any) => {
  createUserCalls.push(payload);
  const err: any = new Error('Connection reset');
  err.status = 500;
  throw err;
};
const signupResRealError = makeRes();
await signup(
  {
    body: {
      name: 'Fail User',
      email: 'fail@example.test',
      password: 'Password123!',
      accepted_terms: 1,
      accepted_terms_at: '2026-12-30T10:00:00Z',
    },
  } as any,
  signupResRealError
);
assert.equal(signupResRealError.statusCode, 500);
assert.equal(createUserCalls.length, 1);

createUserCalls = [];
api.usersApi.createUser = async (payload: any) => {
  createUserCalls.push(payload);
  return { status: 'success', id: 778 };
};
const signupResOk = makeRes();
await signup(
  {
    body: {
      name: 'Ok User',
      email: 'ok@example.test',
      password: 'Password123!',
      accepted_terms: 1,
      accepted_terms_at: '2026-12-30T10:00:00Z',
    },
  } as any,
  signupResOk
);
assert.equal(signupResOk.statusCode, 201);
assert.equal(signupResOk.body.data.accepted_terms_persisted, true);
assert.equal(signupResOk.body.data.user.accepted_terms, 1);
api.usersApi.createUser = originalCreateUser;

// ----- 6) Direct custom field upsert dedupe test (2.2) -----
await upsertCustomFieldValuesForLead({
  leadId: 70,
  extractedValues: [{ field_id: 11, value: 'Pune', field_type: 'text' }],
});
assert.deepEqual(
  customFieldValues.filter((v) => v.lead_id === 70 && v.field_id === 11),
  [{ id: 3, lead_id: 70, field_id: 11, value: 'Pune' }]
);

// ----- 7) Deal conversion-stage 422 guard across direct, MCP, and web-form (3.2) -----
await assert.rejects(
  () =>
    createDealRecord({
      workspaceId,
      name: 'Direct Won Deal',
      value: 1000,
      stage: 'won',
      pipelineSlug: 'default',
    }),
  (err: any) => err instanceof DealValidationError && err.statusCode === 422 && /contract/i.test(err.message)
);
await assert.rejects(
  () =>
    executeCrmTool(
      { workspace_id: workspaceId, user_id: 1 },
      'create_deal',
      { name: 'MCP Won Deal', value: 1000, stage: 'won', pipeline_slug: 'default' }
    ),
  (err: any) => err instanceof DealValidationError && err.statusCode === 422 && /contract/i.test(err.message)
);
const webFormOutcome = await ensureDealForLead({
  workspaceId,
  sourceId: 'src_secret_1',
  lead: { id: 70, name: 'Assigned To 3', email: 'l70@example.test' },
  payload: {},
  sourceRef: 'evt_wf_1',
});
assert.equal(webFormOutcome.status, 'skipped');
assert.equal(webFormOutcome.statusCode, 422);
assert.match(String(webFormOutcome.reason || ''), /contract/i);

// ----- HTTP route tests -----
const app = express();
app.use(express.json({ limit: '10kb' }));
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction): void => {
  const isWebhook = req.path.startsWith('/api/webhook');
  if (
    err?.type === 'entity.parse.failed' ||
    (err instanceof SyntaxError && (err.status === 400 || err.statusCode === 400) && 'body' in err)
  ) {
    res.status(400).json({ status: isWebhook ? 'failed' : 'error', error: 'Invalid JSON payload' });
    return;
  }
  if (err?.type === 'entity.too.large' || err?.status === 413 || err?.statusCode === 413) {
    res.status(413).json({ status: isWebhook ? 'failed' : 'error', error: 'Request payload too large' });
    return;
  }
  next(err);
});
app.post('/api/webhook/:workspaceId', webhookMiddleware);
app.post('/api/webhook/:workspaceId/:sourceId', webhookMiddleware);
app.use('/api/workspaces', workspacesRoutes);
app.use('/api/leads', leadsRoutes);
app.use('/api/sources', sourcesRoutes);
app.use('/api/deals', dealsRoutes);
app.use('/api/debug', debugRoutes);
app.use('/api', customFieldsRoutes);
app.use('/api', leadActivitiesRoutes);

const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const token = (id: number) => jwt.sign({ id, email: `u${id}@example.test` }, process.env.JWT_SECRET!);

async function reqJson(method: string, route: string, userId = 1, body?: unknown, rawBody?: string) {
  const headers: Record<string, string> = {};
  if (userId) headers.Authorization = `Bearer ${token(userId)}`;
  if (rawBody !== undefined || body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    ...(rawBody !== undefined ? { body: rawBody } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, contentType: res.headers.get('content-type') || '', text, json: JSON.parse(text) };
}

try {
  // 1.1: Member lookup failure returns 503
  failMemberLookup = 'throw';
  assert.equal((await reqJson('POST', `/api/workspaces/${workspaceId}/members/invite`, 1, { email: 'admin@example.test' })).status, 503);
  failMemberLookup = 'error';
  assert.equal((await reqJson('POST', `/api/workspaces/${workspaceId}/members/invite`, 1, { email: 'admin@example.test' })).status, 503);
  failMemberLookup = 'none';

  // 1.3: Non-super-admin workspace admin denied on all debug routes
  assert.equal((await reqJson('GET', `/api/debug/webhook-logs/${workspaceId}`, 2)).status, 403);
  assert.equal((await reqJson('GET', `/api/debug/custom-fields/${workspaceId}`, 2)).status, 403);

  // 2.1: Soft-delete, lead update, and source update succeed on NCB quirk
  leadUpdateMode = 'ncb_quirk_success';
  assert.equal((await reqJson('DELETE', '/api/leads/70', 1)).status, 200);
  assert.equal((await reqJson('PUT', '/api/leads/70', 1, { name: 'Updated Name' })).status, 200);
  leadUpdateMode = 'real_fail';
  assert.equal((await reqJson('DELETE', '/api/leads/70', 1)).status, 500);
  leadUpdateMode = 'ok';
  sourceUpdateMode = 'ncb_quirk_success';
  assert.equal((await reqJson('PUT', `/api/sources/${workspaceId}/src_secret_1`, 1, { source: 'Secret Form Renamed' })).status, 200);
  sourceUpdateMode = 'ok';

  // 2.2: GET deduplicates multiselect rows; POST collapses duplicate rows instead of adding another
  const cfGet = await reqJson('GET', '/api/leads/70/custom-field-values', 1);
  assert.equal(cfGet.status, 200);
  assert.equal(cfGet.json.data.length, 2);
  assert.equal(cfGet.json.data.find((r: any) => r.field_id === 10).value, '["Sales, Marketing","Ops","Legal"]');
  const cfPost = await reqJson('POST', '/api/custom-field-values', 1, {
    lead_id: 70,
    field_id: 10,
    value: '["Alpha, One","Beta"]',
  });
  assert.equal(cfPost.status, 200);
  assert.deepEqual(
    customFieldValues.filter((v) => v.lead_id === 70 && v.field_id === 10),
    [{ id: 1, lead_id: 70, field_id: 10, value: '["Alpha, One","Beta"]' }]
  );

  // 2.3: Role-matrix test across assigned vs unassigned leads on activities
  const noteBody = (leadId: number) => ({
    lead_id: leadId,
    workspace_id: workspaceId,
    user_id: 1,
    type: 'note',
    title: 'Note',
    description: 'Body',
  });
  // Elevated roles: owner (1), admin (2), manager (5) — allowed on assigned & unassigned
  for (const elevatedId of [1, 2, 5]) {
    assert.equal((await reqJson('GET', '/api/leads/70/activities', elevatedId)).status, 200);
    assert.equal((await reqJson('GET', '/api/leads/72/activities', elevatedId)).status, 200);
    assert.equal((await reqJson('POST', '/api/leads/72/activities', elevatedId, noteBody(72))).status, 200);
  }
  // Viewer (6): can read, cannot mutate
  assert.equal((await reqJson('GET', '/api/leads/70/activities', 6)).status, 200);
  assert.equal((await reqJson('GET', '/api/leads/72/activities', 6)).status, 200);
  assert.equal((await reqJson('POST', '/api/leads/70/activities', 6, noteBody(70))).status, 403);
  assert.equal((await reqJson('POST', '/api/leads/72/activities', 6, noteBody(72))).status, 403);
  // Member edit+assigned (3): allowed on own lead (70), denied on other (71) and unassigned (72)
  assert.equal((await reqJson('GET', '/api/leads/70/activities', 3)).status, 200);
  assert.equal((await reqJson('POST', '/api/leads/70/activities', 3, noteBody(70))).status, 200);
  assert.equal((await reqJson('PUT', '/api/lead-activities/201', 3, { title: 'Edited' })).status, 200);
  assert.equal((await reqJson('GET', '/api/leads/71/activities', 3)).status, 403);
  assert.equal((await reqJson('GET', '/api/leads/72/activities', 3)).status, 403);
  assert.equal((await reqJson('POST', '/api/leads/72/activities', 3, noteBody(72))).status, 403);
  assert.equal((await reqJson('PUT', '/api/lead-activities/203', 3, { title: 'Nope' })).status, 403);
  assert.equal((await reqJson('DELETE', '/api/lead-activities/203', 3)).status, 403);
  // Member view+assigned+conv:reply (7): GET own ok, GET unassigned 403, POST note 403 on own & unassigned
  assert.equal((await reqJson('GET', '/api/leads/73/activities', 7)).status, 200);
  assert.equal((await reqJson('GET', '/api/leads/72/activities', 7)).status, 403);
  assert.equal((await reqJson('POST', '/api/leads/73/activities', 7, noteBody(73))).status, 403);
  assert.equal((await reqJson('POST', '/api/leads/72/activities', 7, noteBody(72))).status, 403);
  // Member deals:none (8): denied on own lead AND unassigned lead
  assert.equal((await reqJson('GET', '/api/leads/74/activities', 8)).status, 403);
  assert.equal((await reqJson('GET', '/api/leads/72/activities', 8)).status, 403);
  assert.equal((await reqJson('POST', '/api/leads/74/activities', 8, noteBody(74))).status, 403);
  assert.equal((await reqJson('POST', '/api/leads/72/activities', 8, noteBody(72))).status, 403);

  // 2.4: Unmatched source without token returns 401 and does NOT auto-register a source row
  const beforeSources = createdSourceEntries;
  const unauthWh = await reqJson('POST', `/api/webhook/${workspaceId}`, 0, {
    name: 'Attacker',
    email: 'attacker@example.test',
    source: 'brand_new_unregistered_source',
  });
  assert.equal(unauthWh.status, 401);
  assert.equal(createdSourceEntries, beforeSources, 'Unauthenticated webhook must not register source');

  // 2.4: Corrupt registry entry fails closed with 503
  webhookLogs.push({
    id: 6999,
    workspace_id: workspaceId,
    lead_id: 0,
    status: 'source_registry',
    source: 'Corrupt',
    event_id: 'src_corrupt',
    payload: '{not-valid-json',
  });
  assert.equal(
    (await reqJson('POST', `/api/webhook/${workspaceId}`, 0, { name: 'Lead', email: 'x@example.test' })).status,
    503
  );
  webhookLogs = webhookLogs.filter((r) => r.id !== 6999);

  // 2.5: Malformed JSON -> JSON 400; Oversized body -> JSON 413 (no HTML/stack)
  const badJson = await reqJson('POST', `/api/webhook/${workspaceId}`, 0, undefined, '{"broken":');
  assert.equal(badJson.status, 400);
  assert.match(badJson.contentType, /application\/json/);
  assert.equal(badJson.json.status, 'failed');
  assert.equal('stack' in badJson.json, false);

  const bigJson = await reqJson(
    'POST',
    `/api/webhook/${workspaceId}`,
    0,
    undefined,
    JSON.stringify({ pad: 'a'.repeat(12000) })
  );
  assert.equal(bigJson.status, 413);
  assert.match(bigJson.contentType, /application\/json/);
  assert.equal(bigJson.json.status, 'failed');

  // 3.2: REST POST /api/deals maps DealValidationError to HTTP 422
  const deal422 = await reqJson('POST', '/api/deals', 1, {
    workspace_id: workspaceId,
    name: 'REST Won Deal',
    value: 500,
    stage: 'won',
    pipeline_slug: 'default',
  });
  assert.equal(deal422.status, 422);
  assert.match(String(deal422.json.message || ''), /contract/i);

  console.log('PASS: all 11 audit-v3 checks succeeded.');
} finally {
  server.close();
  server.closeAllConnections();
}
