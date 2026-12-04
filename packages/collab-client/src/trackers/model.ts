/** Portable tracker schema, grouping, ordering, and column model. */

export type { TrackerIdentity } from '@alran/runtime/core/DocumentService';
export type { TrackerRecord } from '@alran/runtime/core/TrackerRecord';
export * from '@alran/tracker-schema';
export * from '@alran/runtime/plugins/TrackerPlugin/models/trackerGrouping';
export * from '@alran/runtime/plugins/TrackerPlugin/models/trackerOrdering';
export * from '@alran/runtime/plugins/TrackerPlugin/models/trackerRelationships';
export {
  getCellValue,
  getDefaultColumnConfig,
  getFieldForColumn,
  resolveColumnFieldName,
  resolveColumnsForType,
  type ColumnRenderType,
  type TrackerColumnDef,
  type TypeColumnConfig,
} from '@alran/runtime/plugins/TrackerPlugin/components/trackerColumns';

export type TrackerFilterChip = 'mine' | 'unassigned' | 'high-priority' | 'recently-updated'
  | 'favorites' | 'recently-viewed' | 'recently-edited-by-others' | 'archived';

export type TrackerStatusScope = 'open' | 'all' | 'closed';

export function normalizeTrackerStatusScope(raw: unknown): TrackerStatusScope {
  return raw === 'all' || raw === 'closed' ? raw : 'open';
}

export type SortColumn = 'title' | 'type' | 'status' | 'priority' | 'progress' | 'module'
  | 'lastIndexed' | (string & {});
export type SortDirection = 'asc' | 'desc';
