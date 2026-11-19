'use client';

import { useEffect, useState } from 'react';
import { Lock, LockOpen, Eye, EyeOff } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { useUI } from '@/components/ui/UIProvider';
import { watchApi, hiddenUnlock } from '@/lib/api';

/**
 * Sezioni nascoste (protette da PIN): imposta/cambia il PIN, scegli quali categorie
 * nascondere, e sbloccale per la sessione. Le categorie nascoste spariscono da Rivista,
 * lista Aggiornamenti, Fonti, contatore e Segnalibri (cartella omonima e sottocartelle)
 * finché non si sblocca col PIN.
 */
export default function HiddenSectionsModal({ onClose }: { onClose: () => void }) {
  const ui = useUI();
  const [loading, setLoading] = useState(true);
  const [hasPin, setHasPin] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);
  const [hiddenSet, setHiddenSet] = useState<Set<string>>(new Set());
  const unlocked = hiddenUnlock.active;

  // Campi PIN
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [curPin, setCurPin] = useState('');
  const [unlockPin, setUnlockPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false); // una categoria ha cambiato visibilità → ricarica alla chiusura

  useEffect(() => {
    Promise.all([watchApi.hiddenStatus(), watchApi.sources().catch(() => [])])
      .then(([status, sources]) => {
        setHasPin(status.hasPin);
        setHiddenSet(new Set(status.hiddenCategories));
        const names = new Set<string>(status.hiddenCategories);
        for (const s of sources) if (s.category) names.add(s.category);
        setCategories([...names].sort((a, b) => a.localeCompare(b, 'it')));
      })
      .finally(() => setLoading(false));
  }, []);

  function close() {
    if (dirty) { window.location.reload(); return; }
    onClose();
  }

  async function savePin() {
    if (pin.length < 4) { ui.toast('Il PIN deve avere almeno 4 caratteri', { kind: 'error' }); return; }
    if (pin !== pin2) { ui.toast('I due PIN non coincidono', { kind: 'error' }); return; }
    setBusy(true);
    try {
      await watchApi.setHiddenPin(pin, hasPin ? curPin : undefined);
      setHasPin(true);
      setPin(''); setPin2(''); setCurPin('');
      ui.toast('PIN salvato');
    } catch (err) {
      ui.toast((err as Error).message || 'PIN non salvato', { kind: 'error' });
    } finally { setBusy(false); }
  }

  async function doUnlock() {
    setBusy(true);
    try {
      const { token } = await watchApi.unlockHidden(unlockPin);
      hiddenUnlock.set(token);
      window.location.reload();
    } catch (err) {
      ui.toast((err as Error).message || 'PIN errato', { kind: 'error' });
      setBusy(false);
    }
  }

  function relock() {
    hiddenUnlock.clear();
    window.location.reload();
  }

  async function toggleHidden(name: string) {
    if (!hasPin) { ui.toast('Imposta prima un PIN', { kind: 'error' }); return; }
    const hide = !hiddenSet.has(name);
    try {
      await watchApi.setCategoryHiddenSection(name, hide);
      setHiddenSet((prev) => { const next = new Set(prev); if (hide) next.add(name); else next.delete(name); return next; });
      setDirty(true);
      ui.toast(hide ? `“${name}” è ora una sezione nascosta` : `“${name}” non è più nascosta`);
    } catch (err) {
      ui.toast((err as Error).message || 'Operazione non riuscita', { kind: 'error' });
    }
  }

  return (
    <Modal title="Sezioni nascoste" onClose={close} width={520}>
      {loading ? (
        <div className="flex justify-center py-8" aria-busy="true"><span className="spinner" /></div>
      ) : (
        <div className="hs">
          <p className="text-sm text-fg-muted mb-3">
            Le categorie nascoste spariscono dalla Rivista, dalla lista, dalle Fonti e dal contatore,
            e nei Segnalibri spariscono la cartella con lo stesso nome, le sue sottocartelle e i loro segnalibri
            (anche da ricerca, tag, cestino ed esportazione).
            Servono il PIN per rivederle; lo sblocco dura solo per questa sessione del browser.
          </p>

          {/* Sblocco / stato */}
          {hasPin && hiddenSet.size > 0 && (
            unlocked ? (
              <div className="hs-box">
                <span className="flex items-center gap-2 text-sm"><LockOpen size={15} aria-hidden="true" /> Sezioni sbloccate per questa sessione</span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={relock}><Lock size={14} aria-hidden="true" /> Ri-blocca ora</button>
              </div>
            ) : (
              <div className="hs-box">
                <label className="sr-only" htmlFor="hs-unlock">PIN</label>
                <input id="hs-unlock" className="input" type="password" inputMode="numeric" autoComplete="off"
                  placeholder="PIN per sbloccare" value={unlockPin} onChange={(e) => setUnlockPin(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') doUnlock(); }} data-autofocus />
                <button type="button" className="btn btn-primary btn-sm" onClick={doUnlock} disabled={busy || !unlockPin}><LockOpen size={14} aria-hidden="true" /> Sblocca</button>
              </div>
            )
          )}

          {/* Categorie */}
          <h3 className="hs-h">Categorie</h3>
          {categories.length === 0 ? (
            <p className="text-sm text-fg-muted">Nessuna categoria.</p>
          ) : (
            <ul className="hs-list">
              {categories.map((name) => {
                const hidden = hiddenSet.has(name);
                return (
                  <li key={name} className="hs-row">
                    <span className="truncate">{name}</span>
                    <button type="button" className={`btn btn-sm ${hidden ? 'btn-secondary' : 'btn-ghost'}`} onClick={() => toggleHidden(name)} disabled={!hasPin}
                      title={hidden ? 'È nascosta: clic per mostrarla' : 'Nascondi questa sezione'}>
                      {hidden ? <><EyeOff size={14} aria-hidden="true" /> Nascosta</> : <><Eye size={14} aria-hidden="true" /> Visibile</>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {/* PIN */}
          <h3 className="hs-h">{hasPin ? 'Cambia PIN' : 'Imposta un PIN'}</h3>
          <div className="hs-pin">
            {hasPin && (
              <input className="input" type="password" inputMode="numeric" autoComplete="off" placeholder="PIN attuale" value={curPin} onChange={(e) => setCurPin(e.target.value)} />
            )}
            <input className="input" type="password" inputMode="numeric" autoComplete="off" placeholder={hasPin ? 'Nuovo PIN' : 'PIN (min. 4)'} value={pin} onChange={(e) => setPin(e.target.value)} />
            <input className="input" type="password" inputMode="numeric" autoComplete="off" placeholder="Ripeti il PIN" value={pin2} onChange={(e) => setPin2(e.target.value)} />
            <button type="button" className="btn btn-secondary btn-sm" onClick={savePin} disabled={busy || !pin}>{hasPin ? 'Aggiorna PIN' : 'Salva PIN'}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
