import type { SupabaseClient } from '@supabase/supabase-js';

export type PayoutRequestStatus =
  | 'requested'
  | 'approved'
  | 'held'
  | 'rejected'
  | 'staff_confirmed'
  | 'paid'
  | 'cancelled';

export type PayoutRequest = {
  id: string;
  store_id: string;
  employee_id: string;
  slot: 'jacob' | 'brooke';
  status: PayoutRequestStatus;
  amount_cents: number;
  paid_amount_cents: number | null;
  period_start: string | null;
  period_end: string | null;
  note: string | null;
  review_note: string | null;
  requested_at: string;
  requested_by: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  staff_confirmed_at: string | null;
  paid_at: string | null;
  paid_by: string | null;
  payment_id: string | null;
};

export const OPEN_PAYOUT_STATUSES: PayoutRequestStatus[] = [
  'requested',
  'approved',
  'held',
  'staff_confirmed',
];

export function isOpenPayoutRequest(status: PayoutRequestStatus): boolean {
  return OPEN_PAYOUT_STATUSES.includes(status);
}

export function payoutRequestStatusLabel(
  status: PayoutRequestStatus,
  viewer: 'staff' | 'paul' = 'staff',
): string {
  if (status === 'requested') return viewer === 'paul' ? 'Needs your review' : 'Waiting on Paul';
  if (status === 'approved') {
    return viewer === 'paul' ? 'Approved — waiting for them to confirm paid' : 'Approved — Paul telling Steve';
  }
  if (status === 'held') return 'On hold';
  if (status === 'rejected') return 'Rejected';
  if (status === 'staff_confirmed') {
    return viewer === 'paul' ? 'They confirmed paid — mark paid' : 'You confirmed paid — waiting on Paul';
  }
  if (status === 'paid') return 'Paid';
  return 'Cancelled';
}

/** Soft Friday–Sunday nudge for requesting payout. */
export function isPayoutRequestNudgeDay(now = new Date()): boolean {
  const dow = now.toLocaleDateString('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
  });
  return dow === 'Fri' || dow === 'Sat' || dow === 'Sun';
}

export async function loadMyPayoutRequests(client: SupabaseClient): Promise<PayoutRequest[]> {
  const { data, error } = await client.rpc('portal_payout_requests_mine');
  if (error) throw error;
  return (data || []) as PayoutRequest[];
}

export async function loadOpenPayoutRequests(client: SupabaseClient): Promise<PayoutRequest[]> {
  const { data, error } = await client.rpc('portal_payout_requests_open');
  if (error) {
    // Migration not applied yet.
    if (/portal_payout_requests_open|PGRST202|404|does not exist/i.test(error.message)) return [];
    throw error;
  }
  return (data || []) as PayoutRequest[];
}

export async function createPayoutRequest(client: SupabaseClient, note?: string): Promise<PayoutRequest> {
  const { data, error } = await client.rpc('portal_payout_request_create', {
    p_note: note || null,
  });
  if (error) throw error;
  return data as PayoutRequest;
}

export async function reviewPayoutRequest(
  client: SupabaseClient,
  id: string,
  action: 'approve' | 'hold' | 'reject',
  note?: string,
): Promise<PayoutRequest> {
  const { data, error } = await client.rpc('portal_payout_request_review', {
    p_id: id,
    p_action: action,
    p_note: note || null,
  });
  if (error) throw error;
  return data as PayoutRequest;
}

export async function staffConfirmPayoutRequest(client: SupabaseClient, id: string): Promise<PayoutRequest> {
  const { data, error } = await client.rpc('portal_payout_request_staff_confirm', { p_id: id });
  if (error) throw error;
  return data as PayoutRequest;
}

export async function markPayoutRequestPaid(
  client: SupabaseClient,
  id: string,
  amountCents: number,
  paidAt?: string,
  note?: string,
): Promise<PayoutRequest> {
  const { data, error } = await client.rpc('portal_payout_request_mark_paid', {
    p_id: id,
    p_amount_cents: amountCents,
    p_paid_at: paidAt || new Date().toISOString(),
    p_note: note || null,
  });
  if (error) throw error;
  return data as PayoutRequest;
}

export function openRequestForEmployee(
  rows: PayoutRequest[],
  employeeId: string | null | undefined,
): PayoutRequest | null {
  if (!employeeId) return null;
  return rows.find((r) => r.employee_id === employeeId && isOpenPayoutRequest(r.status)) || null;
}
