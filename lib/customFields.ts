/**
 * Parse custom field options from storage.
 * NoCodeBackend may store select/multiselect options as a JSON array string (e.g. '["Open","Closed"]');
 * legacy or text format is comma-separated (e.g. 'Open,Closed').
 */
export function getCustomFieldOptions(options: string | null | undefined): string[] {
  if (options == null || typeof options !== 'string') return [];
  const t = options.trim();
  if (!t) return [];
  if (t.startsWith('[')) {
    try {
      const parsed = JSON.parse(t) as unknown;
      return Array.isArray(parsed)
        ? parsed.map((v) => (typeof v === 'string' ? v : String(v)).trim()).filter(Boolean)
        : t.split(',').map((o) => o.trim()).filter(Boolean);
    } catch {
      return t.split(',').map((o) => o.trim()).filter(Boolean);
    }
  }
  return t.split(',').map((o) => o.trim()).filter(Boolean);
}

export interface CustomFieldMetadata {
  id: number | string;
  slug?: string | null;
  label?: string | null;
  field_type?: string | null;
  options?: string | null;
}

export interface CustomFieldValueLike {
  id?: number | string;
  lead_id?: number | string;
  field_id: number | string;
  value?: unknown;
}

export interface NormalizedCustomFieldResult {
  ok: true;
  value: string;
  shouldSave: boolean;
}

export interface NormalizedCustomFieldError {
  ok: false;
  error: string;
}

export interface ExtractedCustomFieldValue {
  field_id: number;
  field_slug: string;
  field_label: string;
  field_type: string;
  value: string;
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function toCamelCase(str: string): string {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-zA-Z0-9]+(.)/g, (_m, chr: string) => chr.toUpperCase())
    .replace(/^[A-Z]/, (chr) => chr.toLowerCase());
}

/**
 * Parses a multiselect value from an array, JSON array string, or legacy
 * comma-separated string. JSON arrays preserve values containing commas.
 */
export function parseMultiSelectValue(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    return dedupeStrings(raw.map((item) => (item === null || item === undefined ? '' : String(item))));
  }
  if (typeof raw !== 'string') {
    return dedupeStrings([String(raw)]);
  }

  const trimmed = raw.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return dedupeStrings(
          parsed.map((item) => (item === null || item === undefined ? '' : String(item)))
        );
      }
    } catch {
      // Fall through to legacy comma-separated parsing if malformed.
    }
  }

  return dedupeStrings(trimmed.split(','));
}

/**
 * Collects and deduplicates multiselect items across one or more stored value rows.
 */
export function collectMultiSelectValues(values: unknown): string[] {
  if (!Array.isArray(values)) {
    return parseMultiSelectValue(values);
  }
  const combined: string[] = [];
  for (const entry of values) {
    const raw =
      entry && typeof entry === 'object' && 'value' in entry
        ? (entry as { value?: unknown }).value
        : entry;
    combined.push(...parseMultiSelectValue(raw));
  }
  return dedupeStrings(combined);
}

/**
 * Canonical storage serialization for multiselect values (JSON array string).
 */
export function serializeMultiSelectValue(value: unknown): string {
  const items = parseMultiSelectValue(value);
  return items.length > 0 ? JSON.stringify(items) : '';
}

/**
 * Human-readable display formatting for multiselect values.
 */
export function formatMultiSelectValue(values: unknown): string {
  return collectMultiSelectValues(values).join(', ');
}

/**
 * Validates and normalizes a single custom-field value according to its field type.
 */
export function normalizeCustomFieldValue(
  field: Pick<CustomFieldMetadata, 'field_type' | 'options'>,
  rawValue: unknown
): NormalizedCustomFieldResult | NormalizedCustomFieldError {
  const fieldType = String(field?.field_type || 'text').trim().toLowerCase();

  if (fieldType === 'checkbox') {
    const truthy = rawValue === true || rawValue === 'true' || rawValue === 1 || rawValue === '1';
    return { ok: true, value: truthy ? '1' : '0', shouldSave: true };
  }

  if (rawValue === null || rawValue === undefined) {
    return { ok: true, value: '', shouldSave: false };
  }

  if (fieldType === 'number') {
    if (typeof rawValue === 'string' && rawValue.trim() === '') {
      return { ok: true, value: '', shouldSave: false };
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: 'Custom field value must be a valid number' };
    }
    return { ok: true, value: String(parsed), shouldSave: true };
  }

  if (fieldType === 'multiselect') {
    const serialized = serializeMultiSelectValue(rawValue);
    return { ok: true, value: serialized, shouldSave: serialized !== '' };
  }

  const trimmed = String(rawValue).trim();
  return { ok: true, value: trimmed, shouldSave: trimmed !== '' };
}

function compareRowOrder(a: CustomFieldValueLike, b: CustomFieldValueLike): number {
  const idA = Number(a.id);
  const idB = Number(b.id);
  if (Number.isFinite(idA) && Number.isFinite(idB) && idA !== idB) {
    return idA - idB;
  }
  return 0;
}

/**
 * Deduplicates stored custom-field value rows so each field_id appears once.
 * Multiselect rows are merged and serialized back as a canonical JSON array.
 */
export function dedupeCustomFieldValueRows<T extends CustomFieldValueLike>(
  rows: T[],
  fieldsById?: Map<number, Pick<CustomFieldMetadata, 'field_type'>>
): T[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  const grouped = new Map<number, T[]>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const fieldId = Number(row.field_id);
    if (!Number.isFinite(fieldId) || fieldId <= 0) continue;
    const existing = grouped.get(fieldId);
    if (existing) {
      existing.push(row);
    } else {
      grouped.set(fieldId, [row]);
    }
  }

  const result: T[] = [];
  for (const [fieldId, group] of grouped.entries()) {
    const ordered = [...group].sort(compareRowOrder);
    const primary = ordered[0];
    if (!primary) continue;

    const fieldType = String(fieldsById?.get(fieldId)?.field_type || '').trim().toLowerCase();
    if (fieldType === 'multiselect') {
      const merged = collectMultiSelectValues(ordered);
      result.push({
        ...primary,
        value: merged.length > 0 ? JSON.stringify(merged) : '',
      });
    } else {
      result.push(primary);
    }
  }

  return result;
}

/**
 * Extracts, validates, and normalizes custom-field values from an incoming object payload.
 */
export function extractCustomFieldValuesFromPayload(
  payload: Record<string, unknown> | null | undefined,
  customFields: CustomFieldMetadata[] | null | undefined
): ExtractedCustomFieldValue[] {
  const values: ExtractedCustomFieldValue[] = [];
  if (!payload || typeof payload !== 'object' || !Array.isArray(customFields) || customFields.length === 0) {
    return values;
  }

  for (const field of customFields) {
    const fieldId = Number(field?.id);
    if (!Number.isFinite(fieldId) || fieldId <= 0) continue;

    const slug = String(field.slug || '');
    const label = String(field.label || '');
    const fieldType = String(field.field_type || 'text');

    const keysToTry = [
      slug,
      slug.replace(/_/g, ''),
      slug.replace(/_/g, '-'),
      label.toLowerCase().replace(/\s+/g, '_'),
      label.toLowerCase().replace(/\s+/g, '-'),
      toCamelCase(label),
    ].filter(Boolean);

    let rawValue: unknown = undefined;
    for (const key of keysToTry) {
      if (Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined && payload[key] !== null) {
        rawValue = payload[key];
        break;
      }
    }

    if (rawValue === undefined) continue;

    const normalized = normalizeCustomFieldValue(field, rawValue);
    if (!normalized.ok || !normalized.shouldSave) continue;

    values.push({
      field_id: fieldId,
      field_slug: slug,
      field_label: label,
      field_type: fieldType,
      value: normalized.value,
    });
  }

  return values;
}
