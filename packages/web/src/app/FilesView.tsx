import { currentVersionOf } from '../platform/files';
import { useCallback, useEffect, useState } from 'react';
import { services } from '../services';
import type { PlatformFile } from '../platform/files';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Uploads, downloads and shares on Ottili Files (`/v2/files/*`). */
export function FilesView() {
  const [files, setFiles] = useState<PlatformFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setFiles((await services.files.list()).filter((f) => !f.deleted_at));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function upload(list: FileList | null) {
    if (!list) return;
    setBusy(true);
    try {
      for (const file of [...list]) {
        await services.files.upload({ name: file.name, mediaType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
      }
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function download(file: PlatformFile) {
    try {
      const { url } = await services.files.downloadUrl(file.file_id);
      window.open(url, '_blank', 'noopener');
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function shareWithCompany(file: PlatformFile) {
    try {
      const companyId = (await services.auth.me()).companyId;
      if (!companyId) throw new Error('No company');
      await services.files.share(file.file_id, { kind: 'company', id: companyId });
      window.alert(`${file.name} is now readable by everyone in the company.`);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="alran-page alran-files">
      <h2>Files</h2>
      <div className="alran-toolbar" style={{ padding: 0, border: 0 }}>
        <label className="alran-btn alran-btn-primary">{busy ? 'Uploading…' : 'Upload'}<input type="file" multiple hidden disabled={busy} onChange={(e) => void upload(e.target.files)} /></label>
        <button className="alran-btn" onClick={() => void load()}>Refresh</button>
      </div>
      {error && <div className="alran-error" role="alert">{error}</div>}
      <table className="alran-table">
        <thead><tr><th>Name</th><th>Type</th><th>Size</th><th /></tr></thead>
        <tbody>
          {files.map((f) => (
            <tr key={f.file_id}>
              <td>{f.name}</td>
              <td>{currentVersionOf(f).mediaType ?? (f.state && f.state !== 'available' ? f.state : '')}</td>
              <td>{currentVersionOf(f).byteSize !== null ? `${Math.max(1, Math.ceil(currentVersionOf(f).byteSize! / 1024))} KB` : ''}</td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <button className="alran-btn" onClick={() => void download(f)}>Download</button>{' '}
                <button className="alran-btn" onClick={() => void shareWithCompany(f)}>Share with company</button>{' '}
                <button className="alran-btn" onClick={() => { if (window.confirm(`Delete ${f.name}?`)) void services.files.remove(f.file_id).then(load, (err) => setError(errorText(err))); }}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {files.length === 0 && !error && <p className="alran-note">No files yet.</p>}
    </div>
  );
}
