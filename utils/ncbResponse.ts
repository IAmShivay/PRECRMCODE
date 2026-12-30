export type NcbWriteOperation = 'create' | 'update' | 'delete';

const NCB_SUCCESS_MESSAGES: Record<NcbWriteOperation, ReadonlySet<string>> = {
  create: new Set(['record created successfully']),
  update: new Set(['record updated successfully']),
  delete: new Set(['record deleted successfully']),
};

const ALL_NCB_SUCCESS_MESSAGES = new Set<string>([
  ...NCB_SUCCESS_MESSAGES.create,
  ...NCB_SUCCESS_MESSAGES.update,
  ...NCB_SUCCESS_MESSAGES.delete,
]);

/**
 * Classifies NoCodeBackend write responses.
 * NCB can return `{ status: 'failed', message|error: 'Record updated successfully' }`
 * (and similarly for create/delete) even when the database write succeeded.
 */
export function isNcbWriteSuccess(response: unknown, operation?: NcbWriteOperation): boolean {
  if (!response || typeof response !== 'object') return false;
  const res = response as Record<string, unknown>;
  const status = typeof res.status === 'string' ? res.status.trim().toLowerCase() : '';
  if (status === 'success') return true;
  if (status !== 'failed') return false;

  const allowed = operation ? NCB_SUCCESS_MESSAGES[operation] : ALL_NCB_SUCCESS_MESSAGES;
  const candidates = [res.message, res.error];
  return candidates.some(
    (candidate) => typeof candidate === 'string' && allowed.has(candidate.trim().toLowerCase())
  );
}
