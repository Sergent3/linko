'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Laptop, LogOut, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useUI } from '@/components/ui/UIProvider';
import { auth as authApi } from '@/lib/api';
import type { SessionInfo } from '@/types/api';

const fmtDate = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtFull = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });

/** "Chrome · Windows" dallo User-Agent grezzo (null per le sessioni precedenti a questa funzione) */
function deviceOf(ua: string | null): string {
  if (!ua) return 'Dispositivo sconosciuto';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Version\/.*Safari\//.test(ua) ? 'Safari'
    : /curl/.test(ua) ? 'curl'
    : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows'
    : /Android/.test(ua) ? 'Android'
    : /iPhone|iPad/.test(ua) ? 'iOS'
    : /Mac OS X/.test(ua) ? 'macOS'
    : /Linux/.test(ua) ? 'Linux'
    : '';
  return [browser, os].filter(Boolean).join(' · ');
}

export default function AccountPage() {
  const { user } = useAuth();
  const ui = useUI();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwLoading, setPwLoading] = useState(false);

  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      setSessions(await authApi.sessions());
    } catch {
      setSessions([]);
      ui.toast('Impossibile caricare le sessioni. Ricarica la pagina.', { kind: 'error' });
    }
  }, [ui]);

  useEffect(() => { loadSessions(); }, [loadSessions]);

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPwError('');
    if (newPassword !== confirmPassword) {
      setPwError('La nuova password e la conferma non coincidono.');
      return;
    }
    setPwLoading(true);
    try {
      await authApi.changePassword(currentPassword, newPassword);
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
      ui.toast('Password aggiornata. Le altre sessioni sono state disconnesse.');
      loadSessions();
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Operazione non riuscita. Riprova.');
    } finally {
      setPwLoading(false);
    }
  }

  async function handleRevoke(s: SessionInfo) {
    const ok = await ui.confirm({
      title: s.current ? 'Disconnettere questa sessione?' : 'Disconnettere la sessione?',
      message: s.current
        ? 'È la sessione che stai usando: al prossimo rinnovo dovrai accedere di nuovo.'
        : <>Il dispositivo <strong>{deviceOf(s.userAgent)}</strong> dovrà accedere di nuovo.</>,
      confirmLabel: 'Disconnetti',
      danger: true,
    });
    if (!ok) return;
    try {
      await authApi.revokeSession(s.id);
      setSessions((prev) => prev?.filter((x) => x.id !== s.id) ?? null);
      ui.toast('Sessione disconnessa');
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  async function handleRevokeOthers() {
    const others = (sessions ?? []).filter((s) => !s.current);
    if (others.length === 0) return;
    const ok = await ui.confirm({
      title: 'Disconnettere le altre sessioni?',
      message: <>Le altre <strong>{others.length} sessioni</strong> dovranno accedere di nuovo. Questa resta attiva.</>,
      confirmLabel: 'Disconnetti le altre',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await authApi.revokeOtherSessions();
      setSessions((prev) => prev?.filter((s) => s.current) ?? null);
      ui.toast(res.revoked === 1 ? '1 sessione disconnessa' : `${res.revoked} sessioni disconnesse`);
    } catch {
      ui.toast('Operazione non riuscita. Riprova.', { kind: 'error' });
    }
  }

  const otherCount = (sessions ?? []).filter((s) => !s.current).length;

  return (
    <>
      <div className="toolbar">
        <h1 className="page-title mr-2">Account e sicurezza</h1>
      </div>

      <div className="px-4 pb-10 mx-auto flex flex-col gap-4" style={{ maxWidth: 640 }}>
        <p className="text-sm text-fg-muted">
          {user?.email && <>Accesso come <strong className="text-fg-strong">{user.email}</strong>.</>}
        </p>

        {/* ── Cambio password ── */}
        <section className="card p-5" aria-labelledby="pw-h">
          <h2 id="pw-h" className="text-sm font-semibold text-fg-strong mb-1 flex items-center gap-2">
            <ShieldCheck size={16} className="text-accent-text" aria-hidden="true" /> Cambia password
          </h2>
          <p className="text-xs text-fg-muted mb-4">
            Con la nuova password tutte le altre sessioni vengono disconnesse; questa resta attiva.
          </p>
          <form onSubmit={handleChangePassword}>
            <div className="mb-3">
              <label className="field-label" htmlFor="pw-current">Password attuale</label>
              <input
                id="pw-current" name="currentPassword" className="input" type="password"
                autoComplete="current-password" required
                value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </div>
            <div className="mb-3">
              <label className="field-label" htmlFor="pw-new">Nuova password</label>
              <input
                id="pw-new" name="newPassword" className="input" type="password"
                autoComplete="new-password" required minLength={8}
                value={newPassword} onChange={(e) => setNewPassword(e.target.value)}
              />
              <p className="field-hint">Almeno 8 caratteri.</p>
            </div>
            <div className="mb-4">
              <label className="field-label" htmlFor="pw-confirm">Conferma nuova password</label>
              <input
                id="pw-confirm" name="confirmPassword" className="input" type="password"
                autoComplete="new-password" required minLength={8}
                value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
            <div aria-live="polite">{pwError && <div className="alert-error mb-4">{pwError}</div>}</div>
            <div className="flex justify-end">
              <button type="submit" className="btn btn-primary" disabled={pwLoading || !currentPassword || !newPassword}>
                {pwLoading && <span className="spinner" style={{ width: 14, height: 14, borderColor: 'rgba(255,255,255,0.3)', borderTopColor: '#fff' }} aria-hidden="true" />}
                Aggiorna password
              </button>
            </div>
          </form>
        </section>

        {/* ── Sessioni attive ── */}
        <section className="card overflow-hidden" aria-labelledby="sessions-h">
          <div className="card-header" style={{ justifyContent: 'space-between' }}>
            <span id="sessions-h" className="flex items-center gap-2">
              <Laptop size={16} className="text-accent-text" aria-hidden="true" /> Sessioni attive
            </span>
            {otherCount > 0 && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={handleRevokeOthers}>
                Disconnetti le altre ({otherCount})
              </button>
            )}
          </div>

          {sessions === null ? (
            <div className="flex justify-center py-8"><div className="spinner" aria-label="Caricamento…" /></div>
          ) : sessions.length === 0 ? (
            <p className="empty-state">Nessuna sessione attiva.</p>
          ) : (
            <ul style={{ listStyle: 'none' }}>
              {sessions.map((s, i) => (
                <li key={s.id} className="flex items-center gap-3 px-4 py-3" style={{ borderTop: i > 0 ? '1px solid var(--border)' : undefined }}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-fg-strong text-sm">{deviceOf(s.userAgent)}</span>
                      {s.current && (
                        <span className="chip" style={{ background: 'rgba(52,211,153,0.12)', color: 'var(--success)' }}>
                          <CheckCircle2 size={11} className="mr-1" aria-hidden="true" /> Questa sessione
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-fg-faint mt-0.5">
                      Accesso {fmtFull.format(new Date(s.createdAt))}
                      {s.lastUsedAt && ` · ultimo uso ${fmtDate.format(new Date(s.lastUsedAt))}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm icon-btn-danger"
                    onClick={() => handleRevoke(s)}
                    aria-label={s.current ? 'Disconnetti questa sessione' : `Disconnetti la sessione ${deviceOf(s.userAgent)}`}
                    title="Disconnetti"
                  >
                    <LogOut size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
