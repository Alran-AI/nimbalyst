import { useDocumentPath as useHostDocumentPath } from '@alran/runtime';

export interface DocumentPathContextValue {
  documentPath: string | null;
  documentDir: string | null;
}

export function useDocumentPath(): DocumentPathContextValue {
  return useHostDocumentPath();
}
