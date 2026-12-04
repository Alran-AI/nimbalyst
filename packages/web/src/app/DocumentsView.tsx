import { useCallback, useEffect, useRef, useState } from 'react';
import {
  asTeamDocumentId,
  asTeamJwt,
  asTeamMemberId,
  asTeamOrgId,
  asTeamProjectId,
  mountCollabEditor,
  type CollabEditorHandle,
  type CollabEditorState,
} from '@alran/collab-bundle/editor';
import { services } from '../services';
import type { SignedIn } from './App';
import { collabServerUrl, HOST_SESSION_TOKEN, type DocumentEntry } from '../platform/collab';
import { isReadOnlyMember } from '../platform/auth';
import { fileIdFromReference, fileReference } from '../platform/files';
import { issueUrl } from '../features';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Documents are collab document rooms (`org:{company}:doc:{id}`) on the Platform relay. Two tabs
 * (or two people) on the same document edit one Y.Doc live. Folders and titles come from the team
 * room, which the Platform does not serve yet (#100).
 */
export function DocumentsView({ signedIn }: { signedIn: SignedIn }) {
  const [docs, setDocs] = useState<DocumentEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(() => new URLSearchParams(location.search).get('doc'));
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const companyId = signedIn.company.company_id;
  const readOnly = isReadOnlyMember(signedIn.company);

  const load = useCallback(async () => {
    try {
      setDocs(await services.rooms.listDocuments(companyId));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  function open(documentId: string | null) {
    setSelected(documentId);
    const url = new URL(location.href);
    if (documentId) url.searchParams.set('doc', documentId);
    else url.searchParams.delete('doc');
    history.replaceState(null, '', url);
  }

  async function create() {
    try {
      const entry = await services.rooms.createDocument(companyId, title || 'Untitled');
      setTitle('');
      setDocs((list) => [entry, ...list]);
      open(entry.documentId);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="alran-split alran-documents">
      <aside className="alran-list" aria-label="Documents">
        <div className="alran-toolbar" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <input className="alran-input" placeholder="New document title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="New document title" />
          <button className="alran-btn alran-btn-primary" onClick={() => void create()} disabled={readOnly} data-action="create-document">New document</button>
          <span className="alran-note">Folders and the shared document index: not available yet (<a href={issueUrl(100)} target="_blank" rel="noreferrer">#100</a>).</span>
        </div>
        {error && <div className="alran-error" role="alert">{error}</div>}
        {docs.map((d) => (
          <button key={d.documentId} className="alran-list-item" aria-selected={d.documentId === selected} onClick={() => open(d.documentId)} data-document-id={d.documentId}>
            {d.title}
            <small>{new Date(d.updatedAt).toLocaleString()}</small>
          </button>
        ))}
      </aside>
      {selected ? (
        <DocumentEditor key={`${companyId}:${selected}`} signedIn={signedIn} documentId={selected} readOnly={readOnly} />
      ) : (
        <div className="alran-center alran-note">Select or create a document.</div>
      )}
    </div>
  );
}

function DocumentEditor({ signedIn, documentId, readOnly }: { signedIn: SignedIn; documentId: string; readOnly: boolean }) {
  const element = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<CollabEditorState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!element.current) return;
    let handle: CollabEditorHandle | null = null;
    handle = mountCollabEditor({
      element: element.current,
      source: {
        kind: 'team-room',
        serverUrl: collabServerUrl(services.config.platformWsUrl),
        room: {
          orgId: asTeamOrgId(signedIn.company.company_id),
          // The editor scopes page references by project; documents here have none yet (#117).
          projectId: asTeamProjectId('default'),
          documentId: asTeamDocumentId(documentId),
        },
        auth: {
          scope: 'team',
          memberId: asTeamMemberId(signedIn.subjectId),
          // The Alran web host replaces this with the Platform session (server/server.mjs).
          getTeamJwt: async () => asTeamJwt(HOST_SESSION_TOKEN),
        },
      },
      user: { memberId: asTeamMemberId(signedIn.subjectId), name: null, email: null, role: signedIn.company.roles[0] ?? null },
      readOnly,
      findInPage: true,
      // Images and files go to Ottili Files; the document stores a stable `alran-file:<file_id>`
      // reference and the page resolves it to a short-lived download URL when it renders.
      onUploadAsset: async (file: File) => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const stored = await services.files.upload({ name: file.name, mediaType: file.type, bytes, subjectType: 'alran.document' });
        return { kind: file.type.startsWith('image/') ? 'image' : 'file', src: fileReference(stored.file_id), name: file.name };
      },
      resolveImageSrc: async (src: string) => {
        const fileId = fileIdFromReference(src);
        return fileId ? (await services.files.downloadUrl(fileId)).url : null;
      },
      onStateChange: setState,
      onError: (err) => setError(err.message),
      onBindingError: (err) => setError(`This document could not be shown: ${err.message}`),
      onTermination: (t) => setError(`Document closed: ${t.reason}`),
    });
    return () => {
      const closing = handle;
      handle = null;
      setTimeout(() => closing?.destroy(), 0);
    };
  }, [signedIn.company.company_id, signedIn.subjectId, documentId, readOnly]);

  const connection = (state as { connection?: string } | null)?.connection ?? 'connecting';
  return (
    <section className="alran-session" aria-label="Document">
      <div className="alran-toolbar">
        <strong>{documentId}</strong>
        <span className="alran-note" data-connection={connection}>sync: {connection}</span>
      </div>
      {error && <div className="alran-error" role="alert" style={{ margin: '0 16px' }}>{error}</div>}
      <div className="alran-doc-editor" ref={element} data-testid="document-editor" />
    </section>
  );
}
