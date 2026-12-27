import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errText } from './errText';
import { bayTitle, compareBays, slotPhrase } from './locationPlace';
import './audit.css';

type Bay = { bay_no: number; row_bins: number[]; name?: string | null };
type ScopeChoice = 'all' | 'current' | 'old' | number | '';
type AuditRow = {
  id: string;
  kind: string;
  status: string;
  scope_bay_no: number | null;
  scope_group?: string | null;
  title?: string | null;
  started_by_name: string | null;
  started_at: string;
  finished_at: string | null;
  found_count: number;
  missing_count: number;
  extra_count: number;
};
type LocProgress = {
  code: string;
  bay_no: number | null;
  row_no: number | null;
  bin_no: number | null;
  bay_name?: string | null;
  section?: string | null;
  expected: number;
  found: number;
  missing: number;
  extra: number;
  done: boolean;
};
type AuditDetail = {
  id: string;
  kind: string;
  status: string;
  scope_bay_no: number | null;
  scope_group?: string | null;
  title?: string | null;
  started_by_name: string | null;
  started_at: string;
  locations: LocProgress[];
  found_count: number;
  missing_count: number;
  extra_count: number;
};
type ExpectedItem = {
  sku: string;
  title: string;
  quantity: number;
  mark: 'found' | 'missing' | null;
  location_code?: string | null;
};
type ExtraItem = { sku: string; title: string; extra_action: string | null; note: string | null };
type BinDetail = {
  code: string;
  bay_no?: number | null;
  row_no?: number | null;
  bin_no?: number | null;
  bay_name?: string | null;
  section?: string | null;
  expected: ExpectedItem[];
  extras: ExtraItem[];
  finished: boolean;
};
type SkuHome = {
  code: string;
  bay_no?: number | null;
  bay_name?: string | null;
  row_no?: number | null;
  bin_no?: number | null;
  quantity?: number;
};
type ManualScan = {
  sku: string;
  title: string;
  status: 'found' | 'extra' | string;
  extra_action: string | null;
  note: string | null;
  homes: SkuHome[];
};
type ManualMissing = { sku: string; title: string; homes: SkuHome[] };
type ManualState = {
  id: string;
  kind: string;
  status: string;
  scope_bay_no: number | null;
  bay_name?: string | null;
  title?: string | null;
  scanned: ManualScan[];
  missing: ManualMissing[];
  found_count: number;
  missing_count: number;
  extra_count: number;
};

type Props = {
  client: SupabaseClient;
  variant?: 'app' | 'desktop';
  onBack?: () => void;
  backLabel?: string;
  refreshKey?: number;
  onPullReady?: () => void;
};

function friendly(err: unknown) {
  const raw = errText(err);
  if (raw.includes('bay_not_found')) return 'That bay is not set up.';
  if (raw.includes('bay_required')) return 'Pick the bay you are auditing.';
  if (raw.includes('bay_locked')) return 'That bay is locked after the first SKU.';
  if (raw.includes('audit_not_found')) return 'That audit was not found.';
  if (raw.includes('audit_not_open')) return 'That audit is already finished.';
  if (raw.includes('sku_not_found')) return 'No unit with that SKU.';
  if (raw.includes('sku_not_expected')) return 'That SKU is not expected here.';
  if (raw.includes('sku_already_entered')) return 'That SKU is already on this list.';
  if (raw.includes('location_not_found')) return 'That bin is not set up.';
  if (raw.includes('sku_required')) return 'Enter a SKU.';
  if (raw.includes('title_too_long')) return 'Name is too long (80 characters max).';
  return raw;
}

function auditKindLabel(row: { kind?: string }) {
  if (row.kind === 'no_location') return 'No location';
  if (row.kind === 'manual') return 'Manual audit';
  return 'Location walk';
}

function homePhrase(home: SkuHome) {
  if (home.bay_no != null && home.row_no != null) {
    return slotPhrase(home.bay_no, home.bay_name, home.row_no, home.bin_no ?? null);
  }
  return home.bay_name || home.code;
}

function homesPhrase(homes: SkuHome[] | undefined, note?: string | null) {
  if (note === 'not_in_floor') return 'Not in Floor';
  if (note === 'not_on_floor') return 'Not on the floor in Floor';
  if (!homes || homes.length === 0) return 'No location in Floor';
  return homes.map(homePhrase).join(', ');
}

function scanResultLabel(item: ManualScan) {
  if (item.status === 'found') return 'Belongs in this bay';
  if (item.extra_action === 'not_in_floor' || item.note === 'not_in_floor') return 'Not in Floor';
  return `Wrong place · Floor has it at ${homesPhrase(item.homes, item.note)}`;
}

function auditStatusLabel(row: AuditRow) {
  if (row.status === 'open') return 'In progress';
  if (row.status === 'done') return 'Completed';
  if (row.status === 'canceled') return 'Canceled';
  return row.status;
}

function auditDisplayTitle(
  row: { kind?: string; title?: string | null; scope_bay_no?: number | null; scope_group?: string | null },
  bayName: (n: number) => string,
) {
  const custom = (row.title || '').trim();
  if (custom) return custom;
  return `${auditKindLabel(row)} · ${scopeLabel(row, bayName)}`;
}

function stamp(iso: string) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function locLabel(loc: {
  code: string;
  bay_no?: number | null;
  row_no?: number | null;
  bin_no?: number | null;
  bay_name?: string | null;
}) {
  if (loc.code === '__none__') return 'No location';
  if (loc.code === '__defective__') return 'Defective';
  if (loc.bay_no != null && loc.row_no != null) {
    return slotPhrase(loc.bay_no, loc.bay_name, loc.row_no, loc.bin_no ?? null);
  }
  return loc.bay_name || loc.code;
}

function locSection(loc: LocProgress): 'none' | 'defective' | 'named' | 'old' | 'current' {
  if (loc.section === 'none' || loc.code === '__none__') return 'none';
  if (loc.section === 'defective' || loc.code === '__defective__') return 'defective';
  if (loc.section === 'old' || /^Old\s+/i.test(String(loc.bay_name || ''))) return 'old';
  if (loc.section === 'current' || /^Bay\s+\d+$/i.test(String(loc.bay_name || ''))) return 'current';
  return 'named';
}

function sectionTitle(section: ReturnType<typeof locSection>) {
  if (section === 'none') return 'No location';
  if (section === 'defective') return 'Defective';
  if (section === 'named') return 'Named bays (rugs, large items, trailers, …)';
  if (section === 'old') return 'Old bays';
  return 'Current bays';
}

function scopeLabel(
  row: { kind?: string; scope_bay_no?: number | null; scope_group?: string | null },
  bayName: (n: number) => string,
) {
  if (row.kind === 'no_location') return 'No location';
  if (row.kind === 'manual' && row.scope_bay_no != null) return bayName(row.scope_bay_no);
  if (row.scope_bay_no != null) return bayName(row.scope_bay_no);
  if (row.scope_group === 'current') return 'Current bays';
  if (row.scope_group === 'old') return 'Old bays';
  return 'Full store';
}

function walkRank(loc: LocProgress): number {
  const section = locSection(loc);
  if (section === 'none') return 0;
  if (section === 'defective') return 1;
  if (section === 'named') return 2;
  if (section === 'old') return 3;
  return 4;
}

export function AuditPage({
  client,
  variant = 'desktop',
  onBack,
  backLabel = 'More',
  refreshKey = 0,
  onPullReady,
}: Props) {
  const phone = variant === 'app';
  const [screen, setScreen] = useState<'hub' | 'start' | 'walk' | 'bin' | 'manual'>('hub');
  const [recent, setRecent] = useState<AuditRow[]>([]);
  const [bays, setBays] = useState<Bay[]>([]);
  const [scope, setScope] = useState<ScopeChoice>('all');
  const [audit, setAudit] = useState<AuditDetail | null>(null);
  const [binCode, setBinCode] = useState<string | null>(null);
  const [bin, setBin] = useState<BinDetail | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [extraOpen, setExtraOpen] = useState(!!0);
  const [extraSku, setExtraSku] = useState('');
  const [extraAction, setExtraAction] = useState<'belongs' | 'wrong' | 'not_in_floor' | ''>('');
  const [swipe, setSwipe] = useState<{ id: string; x: number } | null>(null);
  const touchOrigin = useRef<{ id: string; x: number } | null>(null);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [manual, setManual] = useState<ManualState | null>(null);
  const [manualBay, setManualBay] = useState<number | ''>('');
  const [manualSku, setManualSku] = useState('');
  const manualSkuRef = useRef<HTMLInputElement | null>(null);

  const loadRecent = useCallback(async () => {
    const { data, error: e } = await client.rpc('portal_audit_list', { p_limit: 40 });
    if (e) throw e;
    setRecent((data || []) as AuditRow[]);
  }, [client]);

  const loadBays = useCallback(async () => {
    const { data, error: e } = await client.rpc('portal_bay_list');
    if (e) throw e;
    const payload = data as { bays?: Bay[] } | null;
    setBays(payload?.bays || []);
  }, [client]);

  const loadAudit = useCallback(async (id: string) => {
    const { data, error: e } = await client.rpc('portal_audit_get', { p_audit: id });
    if (e) throw e;
    setAudit(data as AuditDetail);
  }, [client]);

  const loadBin = useCallback(async (id: string, code: string) => {
    const { data, error: e } = await client.rpc('portal_audit_bin', { p_audit: id, p_code: code });
    if (e) throw e;
    setBin(data as BinDetail);
  }, [client]);

  const loadManual = useCallback(async (id: string) => {
    const { data, error: e } = await client.rpc('portal_audit_manual_state', { p_audit: id });
    if (e) throw e;
    const next = data as ManualState;
    setManual(next);
    setManualBay(next.scope_bay_no ?? '');
    return next;
  }, [client]);

  useEffect(() => {
    let alive = !!1;
    void (async () => {
      try {
        setError('');
        await loadRecent();
        await loadBays();
      } catch (e) {
        if (alive) setError(friendly(e));
      } finally {
        if (alive) onPullReady?.();
      }
    })();
    return () => { alive = !!0; };
  }, [loadRecent, loadBays, refreshKey, onPullReady]);

  const sortedBays = useMemo(
    () => [...bays].sort((a, b) => compareBays(a, b)),
    [bays],
  );

  const bayName = useMemo(() => {
    const map = new Map(bays.map((b) => [b.bay_no, b.name]));
    return (n: number) => bayTitle(n, map.get(n));
  }, [bays]);

  const walkLocs = useMemo(() => {
    const rows = [...(audit?.locations || [])];
    rows.sort((a, b) => {
      const rank = walkRank(a) - walkRank(b);
      if (rank) return rank;
      const stock = Number(b.expected > 0) - Number(a.expected > 0);
      if (stock) return stock;
      const bay = compareBays(
        { bay_no: a.bay_no ?? 0, bay_name: a.bay_name },
        { bay_no: b.bay_no ?? 0, bay_name: b.bay_name },
      );
      if (bay) return bay;
      return (a.row_no || 0) - (b.row_no || 0) || (a.bin_no || 0) - (b.bin_no || 0);
    });
    return rows;
  }, [audit?.locations]);

  const nextOpen = walkLocs.find((l) => !l.done) || null;
  const noLocationAudit = audit?.kind === 'no_location';
  const specialBin = binCode === '__none__' || binCode === '__defective__'
    || bin?.code === '__none__' || bin?.code === '__defective__';
  const walkSections = useMemo(() => {
    const groups: { key: ReturnType<typeof locSection>; title: string; rows: LocProgress[] }[] = [];
    for (const loc of walkLocs) {
      const key = locSection(loc);
      const last = groups[groups.length - 1];
      if (!last || last.key !== key) groups.push({ key, title: sectionTitle(key), rows: [loc] });
      else last.rows.push(loc);
    }
    return groups;
  }, [walkLocs]);

  const openAudits = useMemo(() => recent.filter((r) => r.status === 'open'), [recent]);
  const completedAudits = useMemo(
    () => recent.filter((r) => r.status === 'done' || r.status === 'canceled'),
    [recent],
  );

  async function startWalk(
    kind: 'location_walk' | 'no_location' = 'location_walk',
    scopeOverride?: ScopeChoice,
  ) {
    setBusy('start');
    setError('');
    const chosen = scopeOverride === undefined ? scope : scopeOverride;
    if (scopeOverride !== undefined) setScope(scopeOverride);
    try {
      const args =
        kind === 'no_location'
          ? { p_scope_bay_no: null, p_scope_group: null, p_kind: 'no_location' }
          : typeof chosen === 'number'
            ? { p_scope_bay_no: chosen, p_scope_group: null, p_kind: 'location_walk' }
            : {
                p_scope_bay_no: null,
                p_scope_group: chosen === '' ? 'all' : chosen,
                p_kind: 'location_walk',
              };
      const { data, error: e } = await client.rpc('portal_audit_start', args);
      if (e) throw e;
      const id = (data as { id: string }).id;
      await loadAudit(id);
      setScreen('walk');
      await loadRecent();
      if (kind === 'no_location') {
        setBinCode('__none__');
        await loadBin(id, '__none__');
        setScreen('bin');
      }
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function openExisting(row: AuditRow) {
    setBusy('open');
    setError('');
    try {
      if (row.kind === 'manual') {
        setAudit(null);
        setBin(null);
        setBinCode(null);
        setManualSku('');
        await loadManual(row.id);
        setScreen('manual');
        return;
      }
      setManual(null);
      await loadAudit(row.id);
      if (row.kind === 'no_location' && row.status === 'open') {
        setBinCode('__none__');
        await loadBin(row.id, '__none__');
        setScreen('bin');
      } else {
        setScreen('walk');
      }
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  function openManual() {
    setError('');
    setAudit(null);
    setBin(null);
    setBinCode(null);
    setManual(null);
    setManualBay('');
    setManualSku('');
    setScreen('manual');
  }

  async function chooseManualBay(bayNo: number) {
    setBusy('manual-bay');
    setError('');
    try {
      if (!manual) {
        const { data, error: e } = await client.rpc('portal_audit_start', {
          p_scope_bay_no: bayNo,
          p_scope_group: null,
          p_kind: 'manual',
        });
        if (e) throw e;
        const id = (data as { id: string }).id;
        await loadManual(id);
        await loadRecent();
      } else if (manual.scope_bay_no !== bayNo) {
        const { error: e } = await client.rpc('portal_audit_manual_set_bay', {
          p_audit: manual.id,
          p_bay_no: bayNo,
        });
        if (e) throw e;
        await loadManual(manual.id);
      } else {
        setManualBay(bayNo);
      }
      queueMicrotask(() => manualSkuRef.current?.focus());
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function submitManualSku() {
    const sku = manualSku.trim();
    if (!sku) return;
    if (!manual || manualBay === '') {
      setError('Pick the bay you are auditing.');
      return;
    }
    setBusy('manual-sku');
    setError('');
    try {
      const { error: e } = await client.rpc('portal_audit_manual_scan', {
        p_audit: manual.id,
        p_sku: sku,
      });
      if (e) throw e;
      setManualSku('');
      await loadManual(manual.id);
      await loadRecent();
      queueMicrotask(() => manualSkuRef.current?.focus());
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function undoManualSku(sku: string) {
    if (!manual) return;
    setBusy(`manual-undo:${sku}`);
    setError('');
    try {
      const { error: e } = await client.rpc('portal_audit_manual_undo', {
        p_audit: manual.id,
        p_sku: sku,
      });
      if (e) throw e;
      await loadManual(manual.id);
      await loadRecent();
      queueMicrotask(() => manualSkuRef.current?.focus());
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function finishManual() {
    if (!manual) return;
    setBusy('manual-finish');
    setError('');
    try {
      const { error: e } = await client.rpc('portal_audit_manual_finish', { p_audit: manual.id });
      if (e) throw e;
      await loadManual(manual.id);
      await loadRecent();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function openBin(code: string) {
    if (!audit) return;
    setBusy('bin');
    setError('');
    try {
      setBinCode(code);
      await loadBin(audit.id, code);
      setScreen('bin');
      setExtraOpen(!!0);
      setExtraSku('');
      setExtraAction('');
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function mark(sku: string, status: 'found' | 'missing') {
    if (!audit || !binCode) return;
    setBusy(`mark:${sku}:${status}`);
    setError('');
    try {
      const { error: e } = await client.rpc('portal_audit_mark', {
        p_audit: audit.id, p_code: binCode, p_sku: sku, p_status: status,
      });
      if (e) throw e;
      await loadBin(audit.id, binCode);
      await loadAudit(audit.id);
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function submitExtra() {
    if (!audit || !binCode || !extraSku.trim() || !extraAction || specialBin) return;
    setBusy('extra');
    setError('');
    try {
      const { error: e } = await client.rpc('portal_audit_add_extra', {
        p_audit: audit.id,
        p_code: binCode,
        p_sku: extraSku.trim(),
        p_action: extraAction,
        p_note: null,
      });
      if (e) throw e;
      setExtraOpen(!!0);
      setExtraSku('');
      setExtraAction('');
      await loadBin(audit.id, binCode);
      await loadAudit(audit.id);
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function finishBin() {
    if (!audit || !binCode) return;
    setBusy('finish-bin');
    setError('');
    try {
      const { error: e } = await client.rpc('portal_audit_finish_bin', {
        p_audit: audit.id, p_code: binCode,
      });
      if (e) throw e;
      if (noLocationAudit) {
        const { error: finishErr } = await client.rpc('portal_audit_finish', { p_audit: audit.id });
        if (finishErr) throw finishErr;
        await loadRecent();
        setAudit(null);
        setBin(null);
        setBinCode(null);
        setScreen('hub');
      } else {
        await loadAudit(audit.id);
        setScreen('walk');
        setBin(null);
        setBinCode(null);
      }
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function finishAudit() {
    if (!audit) return;
    setBusy('finish');
    setError('');
    try {
      const { error: e } = await client.rpc('portal_audit_finish', { p_audit: audit.id });
      if (e) throw e;
      await loadRecent();
      setAudit(null);
      setScreen('hub');
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  async function deleteAudit(id: string) {
    setBusy(`delete:${id}`);
    setError('');
    setSwipe(null);
    touchOrigin.current = null;
    try {
      const { error: e } = await client.rpc('portal_audit_delete', { p_audit: id });
      if (e) throw e;
      if (audit?.id === id || manual?.id === id) {
        setAudit(null);
        setBin(null);
        setBinCode(null);
        setManual(null);
        setManualBay('');
        setManualSku('');
        setScreen('hub');
      }
      if (renameId === id) {
        setRenameId(null);
        setRenameDraft('');
      }
      await loadRecent();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  function beginRename(row: AuditRow) {
    setSwipe(null);
    setRenameId(row.id);
    setRenameDraft((row.title || '').trim() || auditDisplayTitle(row, bayName));
    setError('');
  }

  async function saveRename() {
    if (!renameId) return;
    setBusy(`rename:${renameId}`);
    setError('');
    try {
      const { error: e } = await client.rpc('portal_audit_rename', {
        p_audit: renameId,
        p_title: renameDraft.trim(),
      });
      if (e) throw e;
      if (audit?.id === renameId) {
        setAudit({ ...audit, title: renameDraft.trim() || null });
      }
      setRenameId(null);
      setRenameDraft('');
      await loadRecent();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy('');
    }
  }

  const foundN = bin?.expected.filter((x) => x.mark === 'found').length || 0;
  const missingN = bin?.expected.filter((x) => x.mark === 'missing').length || 0;
  const pendingN = bin?.expected.filter((x) => !x.mark).length || 0;
  const extraN = bin?.extras.length || 0;

  return (
    <div className={`audit-page ${phone ? 'audit-phone' : ''}`}>
      {screen === 'hub' && (
        <>
          <header className="audit-header">
            <div className="audit-header-top">
              <div>
                {phone && onBack && (
                  <button type="button" className="audit-text-btn" onClick={onBack}>{backLabel}</button>
                )}
                <div className="eyebrow">STOCK</div>
                <h1>Audit</h1>
              </div>
              <button
                type="button"
                className="audit-manual-btn"
                disabled={!!busy}
                onClick={openManual}
              >
                Manual audit
              </button>
            </div>
            <p>Find every piece — current bays, Old bays, odd codes, and no location — then put them where they belong.</p>
            <button
              type="button"
              className="audit-primary"
              disabled={!!busy}
              onClick={() => void startWalk('location_walk', 'all')}
            >
              Full store
            </button>
          </header>

          <section className="audit-card-grid" aria-label="Audit types">
            <button
              type="button"
              className="audit-type-card"
              disabled={!!busy}
              onClick={() => void startWalk('location_walk', 'all')}
            >
              <strong>Full store</strong>
              <span>Every bay in the system with stock, plus no location. Start here.</span>
            </button>
            <button type="button" className="audit-type-card" disabled={!!busy} onClick={() => { setScreen('start'); setScope('all'); setError(''); }}>
              <strong>Scoped walk</strong>
              <span>Current bays only, Old bays only, or one bay.</span>
            </button>
            <div className="audit-type-card muted">
              <strong>Sold still here</strong>
              <span>Coming next</span>
            </div>
            <div className="audit-type-card muted">
              <strong>Missing photos</strong>
              <span>Coming next</span>
            </div>
          </section>

          <section className="audit-recent">
            <h2>In progress</h2>
            {openAudits.length === 0 ? (
              <p className="audit-empty">No unfinished audits.</p>
            ) : (
              <ul className="audit-recent-list">
                {openAudits.map((row) => {
                  const dx = swipe?.id === row.id ? swipe.x : 0;
                  return (
                    <li key={row.id} className="audit-recent-swipe">
                      <button
                        type="button"
                        className="audit-swipe-delete"
                        tabIndex={-1}
                        disabled={!!busy}
                        onClick={() => void deleteAudit(row.id)}
                      >
                        Delete
                      </button>
                      <div
                        className="audit-recent-slide"
                        style={{ transform: dx > 0 ? `translateX(${dx}px)` : undefined }}
                        onTouchStart={(e) => {
                          touchOrigin.current = { id: row.id, x: e.touches[0]?.clientX ?? 0 };
                        }}
                        onTouchMove={(e) => {
                          const o = touchOrigin.current;
                          if (!o || o.id !== row.id) return;
                          const x = (e.touches[0]?.clientX ?? 0) - o.x;
                          if (x > 8) setSwipe({ id: row.id, x: Math.min(96, x) });
                          else if (swipe?.id === row.id) setSwipe({ id: row.id, x: 0 });
                        }}
                        onTouchEnd={() => {
                          if (swipe?.id === row.id && swipe.x >= 64) {
                            setSwipe({ id: row.id, x: 88 });
                          } else {
                            setSwipe(null);
                          }
                          touchOrigin.current = null;
                        }}
                      >
                        <div className="audit-recent-row-wrap">
                          <button
                            type="button"
                            className="audit-recent-row"
                            disabled={!!busy}
                            onClick={() => {
                              if (swipe?.id === row.id && swipe.x > 24) {
                                setSwipe(null);
                                return;
                              }
                              void openExisting(row);
                            }}
                          >
                            <span>
                              <strong>{auditDisplayTitle(row, bayName)}</strong>
                              <small>
                                {auditStatusLabel(row)}
                                {' · '}
                                {stamp(row.started_at)}
                                {row.started_by_name ? ` · ${row.started_by_name}` : ''}
                              </small>
                            </span>
                            <small>
                              {row.found_count} found · {row.missing_count} missing · {row.extra_count} extra
                            </small>
                          </button>
                          {!phone && (
                            <button
                              type="button"
                              className="audit-text-btn audit-row-delete"
                              disabled={!!busy}
                              onClick={() => void deleteAudit(row.id)}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {phone && openAudits.length > 0 && (
              <p className="audit-hint audit-swipe-hint">Swipe right on a row, then tap Delete.</p>
            )}
          </section>

          <section className="audit-recent">
            <h2>Completed</h2>
            {completedAudits.length === 0 ? (
              <p className="audit-empty">No completed audits yet.</p>
            ) : (
              <ul className="audit-recent-list">
                {completedAudits.map((row) => {
                  const dx = swipe?.id === row.id ? swipe.x : 0;
                  return (
                    <li key={row.id} className="audit-recent-swipe">
                      <button
                        type="button"
                        className="audit-swipe-delete"
                        tabIndex={-1}
                        disabled={!!busy}
                        onClick={() => void deleteAudit(row.id)}
                      >
                        Delete
                      </button>
                      <div
                        className="audit-recent-slide"
                        style={{ transform: dx > 0 ? `translateX(${dx}px)` : undefined }}
                        onTouchStart={(e) => {
                          touchOrigin.current = { id: row.id, x: e.touches[0]?.clientX ?? 0 };
                        }}
                        onTouchMove={(e) => {
                          const o = touchOrigin.current;
                          if (!o || o.id !== row.id) return;
                          const x = (e.touches[0]?.clientX ?? 0) - o.x;
                          if (x > 8) setSwipe({ id: row.id, x: Math.min(96, x) });
                          else if (swipe?.id === row.id) setSwipe({ id: row.id, x: 0 });
                        }}
                        onTouchEnd={() => {
                          if (swipe?.id === row.id && swipe.x >= 64) {
                            setSwipe({ id: row.id, x: 88 });
                          } else {
                            setSwipe(null);
                          }
                          touchOrigin.current = null;
                        }}
                      >
                        <div className="audit-recent-row-wrap">
                          <button
                            type="button"
                            className="audit-recent-row"
                            disabled={!!busy}
                            onClick={() => {
                              if (swipe?.id === row.id && swipe.x > 24) {
                                setSwipe(null);
                                return;
                              }
                              void openExisting(row);
                            }}
                          >
                            <span>
                              <strong>{auditDisplayTitle(row, bayName)}</strong>
                              <small>
                                {auditStatusLabel(row)}
                                {' · '}
                                {stamp(row.finished_at || row.started_at)}
                                {row.started_by_name ? ` · ${row.started_by_name}` : ''}
                              </small>
                            </span>
                            <small>
                              {row.found_count} found · {row.missing_count} missing · {row.extra_count} extra
                            </small>
                          </button>
                          <button
                            type="button"
                            className="audit-text-btn audit-row-rename"
                            disabled={!!busy}
                            onClick={() => beginRename(row)}
                          >
                            Rename
                          </button>
                          {!phone && (
                            <button
                              type="button"
                              className="audit-text-btn audit-row-delete"
                              disabled={!!busy}
                              onClick={() => void deleteAudit(row.id)}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {phone && completedAudits.length > 0 && (
              <p className="audit-hint audit-swipe-hint">Swipe right to delete · Rename to relabel.</p>
            )}
          </section>
        </>
      )}

      {screen === 'manual' && (
        <section className="audit-panel">
          <header className="audit-subheader">
            <button
              type="button"
              className="audit-text-btn"
              onClick={() => {
                setScreen('hub');
                setManual(null);
                setManualBay('');
                setManualSku('');
              }}
            >
              Back
            </button>
            <h2>{manual?.status === 'done' ? 'Manual audit results' : 'Manual audit'}</h2>
            <span />
          </header>

          {manual?.status !== 'done' && (
            <>
              <label className="audit-field">
                SKU
                <input
                  ref={manualSkuRef}
                  autoFocus
                  inputMode="numeric"
                  value={manualSku}
                  placeholder="Type SKU, then Enter"
                  disabled={!!busy}
                  onChange={(e) => setManualSku(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void submitManualSku();
                    }
                  }}
                />
              </label>
              <label className="audit-field">
                Bay I'm auditing
                <select
                  value={manualBay === '' ? '' : String(manualBay)}
                  disabled={!!busy || (manual?.scanned.length || 0) > 0}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) {
                      setManualBay('');
                      return;
                    }
                    void chooseManualBay(Number(v));
                  }}
                >
                  <option value="">Pick a bay</option>
                  {sortedBays.map((b) => (
                    <option key={b.bay_no} value={String(b.bay_no)}>{bayTitle(b.bay_no, b.name)}</option>
                  ))}
                </select>
              </label>
              <p className="audit-hint">
                Type each SKU you find in this bay, one at a time. Floor will flag pieces that belong somewhere else, then list anything Floor expected here that you did not enter.
              </p>
              <button
                type="button"
                className="audit-primary"
                disabled={!!busy || !manualSku.trim() || manualBay === ''}
                onClick={() => void submitManualSku()}
              >
                {busy === 'manual-sku' ? 'Checking…' : 'Add SKU'}
              </button>
            </>
          )}

          {manual && (
            <>
              <p className="audit-progress">
                {manual.found_count} belong here · {manual.extra_count} wrong place · {manual.missing_count} missing
                {manual.scope_bay_no != null ? ` · ${bayTitle(manual.scope_bay_no, manual.bay_name)}` : ''}
              </p>

              <h3 className="audit-section-title">Entered SKUs</h3>
              {manual.scanned.length === 0 ? (
                <p className="audit-empty">No SKUs entered yet.</p>
              ) : (
                <ul className="audit-manual-list">
                  {manual.scanned.map((item) => (
                    <li key={item.sku} className={`audit-manual-row ${item.status === 'found' ? 'found' : 'wrong'}`}>
                      <div>
                        <strong>{item.title}</strong>
                        <small>
                          SKU {item.sku}
                          {' · '}
                          {scanResultLabel(item)}
                        </small>
                      </div>
                      {manual.status === 'open' && (
                        <button
                          type="button"
                          className="audit-text-btn"
                          disabled={!!busy}
                          onClick={() => void undoManualSku(item.sku)}
                        >
                          Remove
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {manual.status === 'done' && (
                <>
                  <h3 className="audit-section-title">Missing from this bay</h3>
                  {manual.missing.length === 0 ? (
                    <p className="audit-empty">Nothing Floor expected here was missing.</p>
                  ) : (
                    <ul className="audit-manual-list">
                      {manual.missing.map((item) => (
                        <li key={item.sku} className="audit-manual-row missing">
                          <div>
                            <strong>{item.title}</strong>
                            <small>
                              SKU {item.sku}
                              {' · '}
                              Floor has it at {homesPhrase(item.homes)}
                            </small>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}

              {manual.status === 'open' && (
                <div className="audit-bin-footer">
                  <button
                    type="button"
                    className="audit-primary"
                    disabled={!!busy || manual.scope_bay_no == null}
                    onClick={() => void finishManual()}
                  >
                    {busy === 'manual-finish' ? 'Saving…' : 'Done with this bay'}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {screen === 'start' && (
        <section className="audit-panel">
          <header className="audit-subheader">
            <button type="button" className="audit-text-btn" onClick={() => setScreen('hub')}>Back</button>
            <h2>Start location walk</h2>
            <span />
          </header>
          <label className="audit-field">
            Scope
            <select
              value={typeof scope === 'number' ? `bay:${scope}` : scope}
              onChange={(e) => {
                const v = e.target.value;
                if (v.startsWith('bay:')) setScope(Number(v.slice(4)));
                else setScope(v as Exclude<ScopeChoice, number>);
              }}
            >
              <option value="all">Full store (all bays + no location)</option>
              <option value="current">Current bays only (Bay 1–15)</option>
              <option value="old">Old bays only</option>
              {sortedBays.map((b) => (
                <option key={b.bay_no} value={`bay:${b.bay_no}`}>{bayTitle(b.bay_no, b.name)}</option>
              ))}
            </select>
          </label>
          <p className="audit-hint">
            Full store lists every bin that still has stock — Old bays, named spots, odd codes — then No location.
            Use Add extra → Belongs here to move a piece onto a real bay.
          </p>
          <button type="button" className="audit-primary" disabled={!!busy} onClick={() => void startWalk('location_walk')}>
            {busy === 'start' ? 'Starting…' : 'Start walk'}
          </button>
        </section>
      )}

      {screen === 'walk' && audit && (
        <section className="audit-panel">
          <header className="audit-subheader">
            <button type="button" className="audit-text-btn" onClick={() => { setScreen('hub'); setAudit(null); }}>Back</button>
            <h2>{auditDisplayTitle(audit, bayName)}</h2>
            {audit.status === 'open' ? (
              <button type="button" className="audit-text-btn" disabled={!!busy} onClick={() => void finishAudit()}>Finish</button>
            ) : (
              <button
                type="button"
                className="audit-text-btn"
                disabled={!!busy}
                onClick={() => beginRename({
                  id: audit.id,
                  kind: audit.kind,
                  status: audit.status,
                  scope_bay_no: audit.scope_bay_no,
                  scope_group: audit.scope_group,
                  title: audit.title,
                  started_by_name: audit.started_by_name,
                  started_at: audit.started_at,
                  finished_at: null,
                  found_count: audit.found_count,
                  missing_count: audit.missing_count,
                  extra_count: audit.extra_count,
                })}
              >
                Rename
              </button>
            )}
          </header>
          <p className="audit-progress">
            {audit.found_count} found · {audit.missing_count} missing · {audit.extra_count} extra
            {' · '}
            {scopeLabel(audit, bayName)}
          </p>
          {nextOpen && audit.status === 'open' && (
            <button type="button" className="audit-primary" disabled={!!busy} onClick={() => void openBin(nextOpen.code)}>
              Continue {locLabel(nextOpen)}
            </button>
          )}
          {walkSections.map((group) => (
            <div key={group.key} className="audit-walk-section">
              <h3 className="audit-section-title">{group.title}</h3>
              <ul className="audit-loc-list">
                {group.rows.map((loc) => (
                  <li key={loc.code}>
                    <button
                      type="button"
                      className={`audit-loc-row ${loc.done ? 'done' : ''}`}
                      disabled={!!busy || audit.status !== 'open'}
                      onClick={() => void openBin(loc.code)}
                    >
                      <span>
                        <strong>{locLabel(loc)}</strong>
                        <small>
                          {loc.done ? 'Done' : `${loc.expected} expected`}
                          {loc.done ? ` · ${loc.found} found · ${loc.missing} missing · ${loc.extra} extra` : ''}
                        </small>
                      </span>
                      <span>{loc.done ? '✓' : '›'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {screen === 'bin' && audit && bin && binCode && (
        <section className="audit-panel audit-bin">
          <header className="audit-subheader">
            <button
              type="button"
              className="audit-text-btn"
              onClick={() => {
                if (noLocationAudit) {
                  setScreen('hub');
                  setAudit(null);
                  setBin(null);
                  setBinCode(null);
                } else {
                  setScreen('walk');
                  setBin(null);
                  setBinCode(null);
                  setExtraOpen(!!0);
                }
              }}
            >
              {noLocationAudit ? 'Back' : 'Bins'}
            </button>
            <h2>{locLabel(bin)}</h2>
            {!specialBin ? (
              <button type="button" className="audit-primary audit-primary-compact" disabled={!!busy || audit.status !== 'open'} onClick={() => setExtraOpen(!!1)}>
                Add extra
              </button>
            ) : <span />}
          </header>

          <p className="audit-progress">{foundN} found · {missingN} missing · {extraN} extra · {pendingN} left</p>

          <h3 className="audit-section-title">
            {binCode === '__none__' ? 'Unassigned stock' : binCode === '__defective__' ? 'Defective stock' : 'Expected'}
          </h3>
          {bin.expected.length === 0 ? (
            <p className="audit-empty">
              {binCode === '__none__' ? 'Nothing without a location.' : binCode === '__defective__' ? 'No defective stock.' : 'Nothing expected in this bin.'}
            </p>
          ) : (
            <ul className="audit-expected-list">
              {bin.expected.map((item) => (
                <li key={item.sku} className={`audit-expected-row mark-${item.mark || 'pending'}`}>
                  <div>
                    <strong>{item.title}</strong>
                    <small>
                      SKU {item.sku}{item.quantity > 1 ? ` · ×${item.quantity}` : ''}
                      {item.location_code ? ` · ${item.location_code}` : ''}
                    </small>
                  </div>
                  <div className="audit-mark-actions">
                    <button
                      type="button"
                      className={item.mark === 'found' ? 'active' : ''}
                      disabled={!!busy || audit.status !== 'open'}
                      onClick={() => void mark(item.sku, 'found')}
                    >
                      Found
                    </button>
                    <button
                      type="button"
                      className={item.mark === 'missing' ? 'active' : ''}
                      disabled={!!busy || audit.status !== 'open'}
                      onClick={() => void mark(item.sku, 'missing')}
                    >
                      Missing
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {!specialBin && (
            <>
              <h3 className="audit-section-title">Extras</h3>
              {bin.extras.length === 0 ? (
                <div className="audit-extras-empty">
                  <p className="audit-empty">No extras yet.</p>
                  <button type="button" className="audit-primary" disabled={!!busy || audit.status !== 'open'} onClick={() => setExtraOpen(!!1)}>
                    Add extra
                  </button>
                </div>
              ) : (
                <ul className="audit-extra-list">
                  {bin.extras.map((item) => (
                    <li key={item.sku}>
                      <strong>{item.title}</strong>
                      <small>
                        SKU {item.sku}
                        {item.extra_action === 'belongs' ? ' · belongs here' : ''}
                        {item.extra_action === 'wrong' ? ' · wrong location' : ''}
                        {item.extra_action === 'not_in_floor' ? ' · not in Floor' : ''}
                      </small>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}

          {audit.status === 'open' && (
            <div className="audit-bin-footer">
              <button type="button" className="audit-primary" disabled={!!busy} onClick={() => void finishBin()}>
                {busy === 'finish-bin'
                  ? 'Saving…'
                  : specialBin && noLocationAudit
                    ? (pendingN > 0 ? 'Mark remaining missing & finish' : 'Finish')
                    : (pendingN > 0 ? 'Mark remaining missing & next' : 'Next bin')}
              </button>
            </div>
          )}
        </section>
      )}

      {extraOpen && !specialBin && (
        <div className="audit-modal" role="dialog" aria-label="Add extra">
          <div className="audit-modal-card">
            <header className="audit-subheader">
              <button type="button" className="audit-text-btn" onClick={() => setExtraOpen(!!0)}>Cancel</button>
              <h2>Extra in this bin</h2>
              <span />
            </header>
            <label className="audit-field">
              SKU
              <input
                autoFocus
                inputMode="numeric"
                value={extraSku}
                placeholder="Type SKU"
                onChange={(e) => setExtraSku(e.target.value)}
              />
            </label>
            <fieldset className="audit-extra-actions">
              <legend>What should we do?</legend>
              <label><input type="radio" name="extra" checked={extraAction === 'belongs'} onChange={() => setExtraAction('belongs')} /> Belongs here (set location now)</label>
              <label><input type="radio" name="extra" checked={extraAction === 'wrong'} onChange={() => setExtraAction('wrong')} /> Wrong location (note only)</label>
              <label><input type="radio" name="extra" checked={extraAction === 'not_in_floor'} onChange={() => setExtraAction('not_in_floor')} /> Not in Floor</label>
            </fieldset>
            <button
              type="button"
              className="audit-primary"
              disabled={!!busy || !extraSku.trim() || !extraAction}
              onClick={() => void submitExtra()}
            >
              {busy === 'extra' ? 'Saving…' : 'Save extra'}
            </button>
          </div>
        </div>
      )}

      {renameId && (
        <div className="audit-modal" role="dialog" aria-label="Rename audit">
          <div className="audit-modal-card">
            <header className="audit-subheader">
              <button
                type="button"
                className="audit-text-btn"
                onClick={() => { setRenameId(null); setRenameDraft(''); }}
              >
                Cancel
              </button>
              <h2>Rename audit</h2>
              <span />
            </header>
            <label className="audit-field">
              Name
              <input
                autoFocus
                value={renameDraft}
                maxLength={80}
                placeholder="e.g. Dec 14 full store"
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void saveRename();
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="audit-primary"
              disabled={!!busy || !renameDraft.trim()}
              onClick={() => void saveRename()}
            >
              {busy.startsWith('rename:') ? 'Saving…' : 'Save name'}
            </button>
          </div>
        </div>
      )}

      {error && <p className="audit-error" role="alert">{error}</p>}
    </div>
  );
}
