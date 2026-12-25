import { dealAssociationsApi, dealsApi } from './api.js';

export async function getDealOrNull(id: number): Promise<any | null> {
  if (!Number.isFinite(id) || id <= 0) return null;
  try {
    const res = await dealsApi.getDealById(id) as any;
    const log = Array.isArray(res.data) ? res.data[0] : res.data;
    if (res.status !== 'success' || !log || Number(log.id) !== id || String(log.status || '') !== 'deal') return null;
    return log;
  } catch {
    return null;
  }
}

export async function listAssociationsForDeal(workspaceId: number, dealId: number): Promise<any[]> {
  const [sourceRes, targetRes] = await Promise.all([
    dealAssociationsApi.getAssociations({ workspace_id: workspaceId, source_deal_id: dealId, limit: 1000 }) as Promise<any>,
    dealAssociationsApi.getAssociations({ workspace_id: workspaceId, target_deal_id: dealId, limit: 1000 }) as Promise<any>,
  ]);
  const combined = [
    ...(sourceRes?.status === 'success' && Array.isArray(sourceRes.data) ? sourceRes.data : []),
    ...(targetRes?.status === 'success' && Array.isArray(targetRes.data) ? targetRes.data : []),
  ];
  const seen = new Set<string>();
  return combined.filter((row: any) => {
    if (Number(row?.workspace_id) !== workspaceId) return false;
    const src = Number(row?.source_deal_id);
    const tgt = Number(row?.target_deal_id);
    if (src !== dealId && tgt !== dealId) return false;
    const key = Number(row?.id) > 0 ? `id:${Number(row.id)}` : `${src}:${tgt}:${String(row?.type || '')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function listAllAssociationsForWorkspace(workspaceId: number): Promise<any[]> {
  const res = await dealAssociationsApi.getAssociations({ workspace_id: workspaceId }) as any;
  if (res.status !== 'success' || !Array.isArray(res.data)) return [];
  return res.data.filter((row: any) => Number(row.workspace_id) === workspaceId);
}
