import { floorFunctionUrl } from './floorApi';

type EbaySync = { status?: string; progress?: { message?: string }; error?: string };

function syncRunning(sync?: EbaySync | null) {
  return sync?.status === 'running' || sync?.status === 'started' || sync?.status === 'queued';
}

async function readJson(res: Response) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(body.error || `Resync failed (${res.status})`));
  return body;
}

/** Pull eBay and Amazon orders now. Admin only; the function rejects everyone else. */
export async function resyncOrders(accessToken: string): Promise<string> {
  const started = await readJson(await fetch(floorFunctionUrl('orders-resync'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: '{}',
  }));
  const amazonError = started.amazon?.error ? ` Amazon: ${started.amazon.error}` : '';
  if (started.ebay && !started.ebay.ok) {
    throw new Error(String(started.ebay.error || 'eBay sync did not start') + amazonError);
  }

  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const latest = await readJson(await fetch(floorFunctionUrl('ebay-connection'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'sync_status' }),
    }));
    const sync = latest.syncNow as EbaySync | null;
    if (!syncRunning(sync)) {
      if (sync?.status === 'error') throw new Error(sync.error || sync.progress?.message || 'eBay sync failed');
      return `Orders resynced.${amazonError}`;
    }
  }
  return `eBay sync is still running. Refresh Orders in a minute.${amazonError}`;
}
