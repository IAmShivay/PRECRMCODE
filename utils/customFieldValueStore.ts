import { customFieldValuesApi } from '../services/api.js';
import type { ApiResponse, CustomFieldValue } from '../types/index.js';
import {
  normalizeCustomFieldValue,
  type CustomFieldMetadata,
} from '../lib/customFields.js';

export interface CustomFieldUpsertEntry {
  field_id: number;
  value: string;
  field_type?: string | null;
  options?: string | null;
}

function sortRowsById(rows: CustomFieldValue[]): CustomFieldValue[] {
  return [...rows].sort((a, b) => {
    const idA = Number(a.id);
    const idB = Number(b.id);
    if (Number.isFinite(idA) && Number.isFinite(idB) && idA !== idB) {
      return idA - idB;
    }
    return 0;
  });
}

function groupRowsByFieldId(rows: CustomFieldValue[]): Map<number, CustomFieldValue[]> {
  const grouped = new Map<number, CustomFieldValue[]>();
  for (const row of rows) {
    const fid = Number(row.field_id);
    if (!Number.isFinite(fid) || fid <= 0) continue;
    const list = grouped.get(fid);
    if (list) {
      list.push(row);
    } else {
      grouped.set(fid, [row]);
    }
  }
  return grouped;
}

/**
 * Deletes duplicate custom-field rows for a given field, preserving `keepId`.
 */
export async function deleteDuplicateCustomFieldRows(
  rows: CustomFieldValue[],
  keepId?: number
): Promise<void> {
  const ordered = sortRowsById(rows);
  for (const row of ordered) {
    const rowId = Number(row.id);
    if (!Number.isFinite(rowId) || rowId <= 0) continue;
    if (keepId !== undefined && rowId === keepId) continue;
    await customFieldValuesApi.deleteCustomFieldValue(rowId).catch(() => {});
  }
}

/**
 * Upserts one custom-field value for a lead, validating/normalizing by field metadata
 * and collapsing any duplicate rows for the same `(lead_id, field_id)`.
 */
export async function upsertSingleCustomFieldValue(options: {
  leadId: number;
  fieldId: number;
  rawValue: unknown;
  field?: Pick<CustomFieldMetadata, 'field_type' | 'options'>;
}): Promise<{ ok: true; response: ApiResponse<CustomFieldValue>; value: string } | { ok: false; error: string }> {
  const { leadId, fieldId, rawValue, field } = options;
  const normalized = field
    ? normalizeCustomFieldValue(field, rawValue)
    : { ok: true as const, value: rawValue === null || rawValue === undefined ? '' : String(rawValue), shouldSave: true };

  if (!normalized.ok) {
    return normalized;
  }

  let existingRows: CustomFieldValue[] = [];
  const existingResponse = (await customFieldValuesApi.getCustomFieldValues(leadId)) as ApiResponse<CustomFieldValue[]>;
  if (existingResponse.status === 'success' && Array.isArray(existingResponse.data)) {
    existingRows = sortRowsById(
      existingResponse.data.filter((row) => Number(row.field_id) === Number(fieldId))
    );
  }

  const primary = existingRows[0];
  if (!normalized.shouldSave && String(field?.field_type || '').toLowerCase() === 'multiselect') {
    await deleteDuplicateCustomFieldRows(existingRows);
    return {
      ok: true,
      response: { status: 'success', data: undefined as any },
      value: '',
    };
  }

  if (primary?.id) {
    const response = (await customFieldValuesApi.updateCustomFieldValue(Number(primary.id), {
      value: normalized.value,
    })) as ApiResponse<CustomFieldValue>;
    await deleteDuplicateCustomFieldRows(existingRows, Number(primary.id));
    return { ok: true, response, value: normalized.value };
  }

  const response = (await customFieldValuesApi.createCustomFieldValue({
    lead_id: leadId,
    field_id: fieldId,
    value: normalized.value,
  })) as ApiResponse<CustomFieldValue>;
  return { ok: true, response, value: normalized.value };
}

/**
 * Batch-upserts custom-field values for a lead, validating/normalizing values and
 * collapsing duplicate rows for each field_id into a single canonical row.
 */
export async function upsertCustomFieldValuesForLead(options: {
  leadId: number;
  extractedValues: CustomFieldUpsertEntry[];
}): Promise<{ saved: number; errors: string[] }> {
  const { leadId, extractedValues } = options;
  if (!Array.isArray(extractedValues) || extractedValues.length === 0) {
    return { saved: 0, errors: [] };
  }

  const errors: string[] = [];
  let saved = 0;

  let existingByFieldId = new Map<number, CustomFieldValue[]>();
  try {
    const existingResponse = (await customFieldValuesApi.getCustomFieldValues(leadId)) as ApiResponse<CustomFieldValue[]>;
    if (existingResponse.status === 'success' && Array.isArray(existingResponse.data)) {
      existingByFieldId = groupRowsByFieldId(existingResponse.data);
    }
  } catch (error) {
    errors.push((error as Error).message || 'Failed to load existing custom field values');
  }

  for (const field of extractedValues) {
    try {
      const normalized = field.field_type
        ? normalizeCustomFieldValue(
            { field_type: field.field_type, options: field.options ?? null },
            field.value
          )
        : { ok: true as const, value: String(field.value ?? ''), shouldSave: true };

      if (!normalized.ok) {
        errors.push(normalized.error);
        continue;
      }

      if (!normalized.shouldSave && String(field.field_type || '').toLowerCase() !== 'checkbox') {
        continue;
      }

      const existingRows = sortRowsById(existingByFieldId.get(Number(field.field_id)) || []);
      const primary = existingRows[0];

      if (primary?.id) {
        await customFieldValuesApi.updateCustomFieldValue(Number(primary.id), {
          value: normalized.value,
        });
        await deleteDuplicateCustomFieldRows(existingRows, Number(primary.id));
      } else {
        await customFieldValuesApi.createCustomFieldValue({
          lead_id: leadId,
          field_id: Number(field.field_id),
          value: normalized.value,
        });
      }
      saved++;
    } catch (error) {
      errors.push((error as Error).message || `Failed to save custom field ${field.field_id}`);
    }
  }

  return { saved, errors };
}
