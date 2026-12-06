import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errText } from './errText';
import { planBayReassign, planBinReassign, reassignRpcPairs, wholeBayButton } from './locationReassign';
import {
  bayTitle,
  compareBays,
  layoutSummary,
  openRowsNote,
  slotCompact,
  slotPhrase,
  unitsLabel,
} from './locationPlace';

type Bay = { bay_no: number; row_bins: number[]; name?: string | null };
type Loc = { code: string; bay_no: number; row_no: number; bin_no: number | null; stock: number };
type RecentPair = { from: string; to: string; units: number };
type RecentMove = {
  id: string;
  created_at: string;
  units: number;
  bins: number;
  pairs: RecentPair[];
  undoable: boolean;
};

function moveError(err: unknown) {
  const raw = errText(err);
  if (raw.includes('stock_changed')) return 'That stock has moved since, so it can’t be undone.';
  if (raw.includes('already_undone')) return 'That move was already undone.';
  if (raw.includes('pair_same_location')) return 'From and to cannot be the same bin.';
  if (raw.includes('pair_overlap')) return 'A bin cannot be both a source and a destination in the same move.';
  if (raw.includes('pair_duplicate_from')) return 'The same source bin is listed twice.';
  if (raw.includes('location_not_found')) return 'That bin is not set up.';
  if (raw.includes('pairs_required')) return 'Pick at least one bin to move.';
  return raw;
}

export function MoveStock({
  client,
  bays,
  locations,
  phone,
  busy,
  seed,
  onBusy,
  onError,
  onRefresh,
}: {
  client: SupabaseClient;
  bays: Bay[];
  locations: Loc[];
  phone: boolean;
  busy: boolean;
  seed: { tab: 'bin' | 'bay'; fromBay: string; nonce: number };
  onBusy: (busy: boolean) => void;
  onError: (message: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const orderedBays = useMemo(() => [...bays].sort(compareBays), [bays]);
  const [tab, setTab] = useState<'bin' | 'bay'>(seed.tab);
  const [fromBin, setFromBin] = useState('');
  const [toBay, setToBay] = useState('');
  const [toRow, setToRow] = useState('1');
  const [toBin, setToBin] = useState('1');
  const [fromBay, setFromBay] = useState(seed.fromBay);
  const [toBayWhole, setToBayWhole] = useState('');
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [success, setSuccess] = useState('');
  const [recent, setRecent] = useState<RecentMove[]>([]);

  const section = phone ? 'app-section-label' : 'loc-section';

  function bayOf(bayNo: number) {
    return bays.find((row) => row.bay_no === bayNo);
  }

  function phrase(loc: Loc) {
    return slotPhrase(loc.bay_no, bayOf(loc.bay_no)?.name, loc.row_no, loc.bin_no);
  }

  function compact(code: string) {
    const loc = locations.find((row) => row.code === code);
    if (!loc) return code;
    return slotCompact(loc.bay_no, bayOf(loc.bay_no)?.name, loc.row_no, loc.bin_no);
  }

  async function loadRecent() {
    const { data, error } = await client.rpc('portal_recent_location_moves');
    if (error) throw error;
    setRecent((Array.isArray(data) ? data : []) as RecentMove[]);
  }

  useEffect(() => {
    setTab(seed.tab);
    setFromBay(seed.fromBay);
    setFromBin('');
    setOverrides({});
    setSuccess('');
    onError('');
  }, [seed.nonce]);

  useEffect(() => {
    void loadRecent().catch((err) => onError(moveError(err)));
  }, [client, seed.nonce]);

  useEffect(() => {
    if (toBay) return;
    const first = orderedBays[0];
    if (first) setToBay(String(first.bay_no));
  }, [orderedBays, toBay]);

  const chosenToBay = toBay || (orderedBays[0] ? String(orderedBays[0].bay_no) : '');
  const destBay = bayOf(Number(chosenToBay));
  const destRows = destBay?.row_bins.length || 0;
  const rowIndex = Math.max(0, Number(toRow) - 1);
  const destBinCount = destBay?.row_bins[rowIndex] ?? 0;

  useEffect(() => {
    if (!destBay) return;
    if (Number(toRow) > destBay.row_bins.length) setToRow('1');
  }, [destBay, toRow]);

  useEffect(() => {
    if (destBinCount === 0) {
      if (toBin !== '') setToBin('');
      return;
    }
    const bin = Number(toBin);
    if (!Number.isInteger(bin) || bin < 1 || bin > destBinCount) setToBin('1');
  }, [destBinCount, toBin]);

  const stocked = useMemo(
    () => locations.filter((row) => Number(row.stock || 0) > 0).sort((a, b) => (
      compareBays(bayOf(a.bay_no) || a, bayOf(b.bay_no) || b) || a.row_no - b.row_no || (a.bin_no || 0) - (b.bin_no || 0)
    )),
    [locations, bays],
  );

  const fromLoc = locations.find((row) => row.code === fromBin) || null;
  const destLoc = destBay
    ? locations.find((row) => row.bay_no === destBay.bay_no && row.row_no === Number(toRow) && (destBinCount === 0 ? row.bin_no == null : row.bin_no === Number(toBin))) || null
    : null;
  const sameBin = Boolean(fromLoc && destLoc && fromLoc.code === destLoc.code);
  const onePlan = fromLoc && destLoc && !sameBin ? planBinReassign(fromLoc.code, destLoc.code, fromLoc.stock) : null;

  const sourceBay = bayOf(Number(fromBay));
  const wholeDest = bayOf(Number(toBayWhole));
  const sourceCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const row of locations) {
      if (row.bay_no === Number(fromBay) && Number(row.stock || 0) > 0) codes.add(row.code);
    }
    return codes;
  }, [locations, fromBay]);

  const wholePlan = sourceBay && wholeDest
    ? planBayReassign(sourceBay.bay_no, wholeDest.bay_no, locations, overrides)
    : { pairs: [], blocked: [] };
  const wholeButton = wholeBayButton(wholePlan);
  const wholeLines = locations
    .filter((row) => row.bay_no === Number(fromBay) && Number(row.stock || 0) > 0)
    .sort((a, b) => a.row_no - b.row_no || (a.bin_no || 0) - (b.bin_no || 0));

  const destChoices = locations
    .filter((row) => !sourceCodes.has(row.code))
    .sort((a, b) => compareBays(bayOf(a.bay_no) || a, bayOf(b.bay_no) || b) || a.row_no - b.row_no || (a.bin_no || 0) - (b.bin_no || 0));

  async function runMove(pairs: { from: string; to: string }[], done: string) {
    onBusy(true);
    onError('');
    setSuccess('');
    try {
      const { error } = await client.rpc('portal_reassign_location_stock', { p_pairs: pairs });
      if (error) throw error;
      await onRefresh();
      await loadRecent();
      setSuccess(done);
      setFromBin('');
      setOverrides({});
    } catch (err) {
      onError(moveError(err));
    } finally {
      onBusy(false);
    }
  }

  async function undo(id: string) {
    onBusy(true);
    onError('');
    setSuccess('');
    try {
      const { error } = await client.rpc('portal_undo_location_move', { p_id: id });
      if (error) throw error;
      await onRefresh();
      await loadRecent();
      setSuccess('✓ Undone');
    } catch (err) {
      onError(moveError(err));
    } finally {
      onBusy(false);
    }
  }

  const bayChoices = (selected: string) => orderedBays.filter((row) => String(row.bay_no) !== selected);

  return (
    <div className="move-stock">
      <div className="move-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'bin'} className={tab === 'bin' ? 'is-on' : ''} disabled={busy} onClick={() => { setTab('bin'); setSuccess(''); onError(''); }}>One bin</button>
        <button type="button" role="tab" aria-selected={tab === 'bay'} className={tab === 'bay' ? 'is-on' : ''} disabled={busy} onClick={() => { setTab('bay'); setSuccess(''); onError(''); }}>Whole bay</button>
      </div>

      {tab === 'bin' ? (
        <>
          <div className={section}>FROM</div>
          <label className="loc-field">Bin
            <select aria-label="From bin" value={fromBin} disabled={busy || !stocked.length} onChange={(event) => { setFromBin(event.target.value); setSuccess(''); }}>
              <option value="">{stocked.length ? 'Choose a bin' : 'No stocked bins'}</option>
              {orderedBays.map((bay) => {
                const rows = stocked.filter((row) => row.bay_no === bay.bay_no);
                if (!rows.length) return null;
                return (
                  <optgroup key={bay.bay_no} label={bayTitle(bay.bay_no, bay.name)}>
                    {rows.map((row) => (
                      <option key={row.code} value={row.code}>{phrase(row)} — {unitsLabel(row.stock)}</option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </label>
          <div className={section}>TO</div>
          <div className="move-to">
            <label className="loc-field">Bay
              <select aria-label="To bay" value={chosenToBay} disabled={busy || !orderedBays.length} onChange={(event) => { setToBay(event.target.value); setToRow('1'); setToBin('1'); setSuccess(''); }}>
                {orderedBays.map((bay) => (
                  <option key={bay.bay_no} value={String(bay.bay_no)}>{bayTitle(bay.bay_no, bay.name)}</option>
                ))}
              </select>
            </label>
            <label className="loc-field">Row
              <select aria-label="To row" value={toRow} disabled={busy || !destRows} onChange={(event) => { setToRow(event.target.value); setToBin('1'); setSuccess(''); }}>
                {Array.from({ length: destRows }, (_, index) => (
                  <option key={index + 1} value={String(index + 1)}>Row {index + 1}</option>
                ))}
              </select>
            </label>
            <label className="loc-field">Bin
              <select aria-label="To bin" value={destBinCount === 0 ? '' : toBin} disabled={busy || !destBay} onChange={(event) => { setToBin(event.target.value); setSuccess(''); }}>
                {destBinCount === 0
                  ? <option value="">Floor</option>
                  : Array.from({ length: destBinCount }, (_, index) => (
                    <option key={index + 1} value={String(index + 1)}>Bin {index + 1}</option>
                  ))}
              </select>
            </label>
          </div>
          <p className="move-muted">{!destLoc ? 'That bin is not set up.' : Number(destLoc.stock || 0) > 0 ? `Has ${unitsLabel(destLoc.stock)}` : 'Empty'}</p>
          {fromLoc && destLoc && !sameBin && (
            <>
              <p className="move-line">{unitsLabel(fromLoc.stock)} will move to {phrase(destLoc)}.</p>
              {Number(destLoc.stock || 0) > 0 && (
                <p className="move-muted">That bin already holds {unitsLabel(destLoc.stock)} — stock will be combined.</p>
              )}
            </>
          )}
          {sameBin && <p className="move-bad">From and to cannot be the same bin.</p>}
          <button
            type="button"
            className="move-go"
            disabled={busy || !onePlan?.pair}
            onClick={() => {
              if (!onePlan?.pair || !destLoc) return;
              void runMove(reassignRpcPairs([onePlan.pair]), `✓ Moved ${unitsLabel(onePlan.pair.stock)} to ${phrase(destLoc)}`);
            }}
          >
            {busy ? 'Moving…' : 'Move'}
          </button>
        </>
      ) : (
        <>
          <div className={section}>FROM BAY</div>
          <label className="loc-field">Bay
            <select aria-label="From bay" value={fromBay} disabled={busy || !orderedBays.length} onChange={(event) => { setFromBay(event.target.value); setOverrides({}); setSuccess(''); }}>
              <option value="">Choose a bay</option>
              {orderedBays.map((bay) => (
                <option key={bay.bay_no} value={String(bay.bay_no)}>
                  {`${bayTitle(bay.bay_no, bay.name)} — ${layoutSummary(bay.row_bins)} · ${unitsLabel(locations.filter((row) => row.bay_no === bay.bay_no).reduce((sum, row) => sum + Number(row.stock || 0), 0))}`}
                </option>
              ))}
            </select>
          </label>
          <div className={section}>TO BAY</div>
          <label className="loc-field">Bay
            <select aria-label="To bay" value={toBayWhole} disabled={busy || !orderedBays.length} onChange={(event) => { setToBayWhole(event.target.value); setOverrides({}); setSuccess(''); }}>
              <option value="">Choose a bay</option>
              {bayChoices(fromBay).map((bay) => (
                <option key={bay.bay_no} value={String(bay.bay_no)}>
                  {`${bayTitle(bay.bay_no, bay.name)} — ${layoutSummary(bay.row_bins)} · ${unitsLabel(locations.filter((row) => row.bay_no === bay.bay_no).reduce((sum, row) => sum + Number(row.stock || 0), 0))}`}
                </option>
              ))}
            </select>
          </label>
          {sourceBay && wholeDest && openRowsNote(sourceBay.row_bins.length, wholeDest.row_bins.length, bayTitle(wholeDest.bay_no, wholeDest.name)) && (
            <p className="move-muted">{openRowsNote(sourceBay.row_bins.length, wholeDest.row_bins.length, bayTitle(wholeDest.bay_no, wholeDest.name))}</p>
          )}
          {wholeDest && wholeLines.map((row) => {
            const pair = wholePlan.pairs.find((item) => item.from === row.code);
            const missing = !pair;
            const value = pair?.to || '';
            return (
              <div className={missing ? 'move-line move-bad' : 'move-line'} key={row.code}>
                <span>{compact(row.code)} · {unitsLabel(row.stock)}</span>
                <select
                  aria-label={`Destination for ${compact(row.code)}`}
                  value={value}
                  disabled={busy}
                  onChange={(event) => {
                    setOverrides((current) => ({ ...current, [row.code]: event.target.value }));
                    setSuccess('');
                  }}
                >
                  {missing && <option value="">Choose a bin…</option>}
                  {destChoices.map((choice) => (
                    <option key={choice.code} value={choice.code}>
                      {compact(choice.code)}{Number(choice.stock || 0) > 0 ? ' · combine' : ''}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
          <button
            type="button"
            className="move-go"
            disabled={busy || !toBayWhole || wholeButton.disabled}
            onClick={() => {
              const totals = wholePlan.pairs.reduce((sum, row) => sum + row.stock, 0);
              const name = wholeDest ? bayTitle(wholeDest.bay_no, wholeDest.name) : 'the bay';
              void runMove(
                reassignRpcPairs(wholePlan.pairs),
                `✓ Moved ${wholePlan.pairs.length} bin${wholePlan.pairs.length === 1 ? '' : 's'} · ${unitsLabel(totals)} to ${name}`,
              );
            }}
          >
            {busy ? 'Moving…' : !fromBay || !toBayWhole ? 'Choose a bay' : wholeButton.label}
          </button>
        </>
      )}

      {success && <p className="move-ok" role="status">{success}</p>}

      <div className={section}>RECENT MOVES</div>
      {recent.length === 0 ? (
        <p className="move-muted">No moves yet.</p>
      ) : recent.map((move) => {
        const only = move.pairs.length === 1 ? move.pairs[0] : null;
        const label = only
          ? `${compact(only.from)} → ${compact(only.to)} · ${unitsLabel(Number(only.units || move.units || 0))}`
          : `${move.bins} bins · ${unitsLabel(Number(move.units || 0))}`;
        return (
          <div className="move-row" key={move.id}>
            <span>{label}</span>
            <button type="button" className="move-undo" disabled={busy || !move.undoable} onClick={() => void undo(move.id)}>Undo</button>
          </div>
        );
      })}
    </div>
  );
}
