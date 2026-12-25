# Handoff — Paul / Floor cloud agent (Dec 2026)

**For:** the next Cursor cloud agent picking up Paul’s Floor work  
**Repo:** `Lordsleezy/inventory` (Floor admin, POS, Supabase, Netlify functions)  
**Also touched:** `Lordsleezy/openbox-store-web` (openboxindustries.com)  
**Master tip when written:** `e93d6d6b` — *Move Audit and Tickets under phone More*  
**Tone:** Paul is direct. Plan when he says plan. Ship when he says ship. Don’t cancel eBay/CJ orders unless he asks. Don’t lecture. Do the work.

---

## Hard rules (do not forget)

From `AGENTS.md` and Paul:

1. **Merge to `master` only.** Never push/merge to `release`. Never Netlify-deploy yourself. Never `supabase db push` to live.
2. **Live updates** = daily 6 AM release job **or** Paul asks for **Release now** → `gh workflow run "Release now" --ref master`. Watch the run; if `gh` 403s, still check `gh run list --workflow "Release now"` — Cursor often dispatches as `Lordsleezy` anyway. **Do not claim live until promote succeeds.**
3. **Do not Release unprompted.** When he says release, release. He has told agents this repeatedly; he gets angry if you refuse after a clear ask.
4. **Agent eyes** (phone UI screenshots):  
   `npx --yes -p playwright@1.66.0 node scripts/agent-eyes.mjs --path receive`  
   Secrets: `FLOOR_AGENT_USERNAME` / `FLOOR_AGENT_EMAIL` / `FLOOR_AGENT_PASSWORD` (never print/commit). Screenshots → `/opt/cursor/artifacts/agent-eyes/`. See `ops/agent-eyes/README.md`.
5. **Depop:** after every confirmed publish, call `floor_depop_record_listing` and verify the listings row (`docs/depop-listing-agent.md`).

---

## Who / roles

| Person | Role |
|--------|------|
| **Paul** | Admin / final authority. Approves payouts. Tells Steve to pay. |
| **Steve** | Owner desk. Pays Jacob/Brooke when Paul says. |
| **Jacob / Brooke** | Staff. Request payout from Floor; confirm when paid. |
| **CJ** | Dropship supplier (CJdropshipping). US warehouses preferred; China gated. |

---

## What’s live on master right now (high signal)

### A. Floor Tickets (just shipped)

- **#658** — Tickets tab: **Can't scan** / **Technical** / **Other**  
  - Table `desk_tickets` + RPCs: `portal_desk_ticket_list` / `_create` / `_set_status`  
  - Migration: `supabase/migrations/20261231172000_desk_tickets.sql`  
  - UI: `apps/admin/src/TicketsPage.tsx`  
  - Status flow: Open → In progress → Done. Store-wide queue. No Slack/SLA v1.
- **#660** — Audit + Tickets **removed from phone bottom bar**; both live under **More** (admin/owner/staff). Restores More tab that was crowded off the bar.
- Desktop: Tickets still under Stock in desk nav.
- **Needs:** migration applied via Release (Release now already ran after #660 merge — confirm live has the table if tickets 500).

### B. Dropship / CJ / eBay DS (big ongoing thread)

Shipped across many PRs; core stock/place/ingest gates in **#644** (+ earlier #643 place fix, #621 variations, #620 draft→Inactive, #618 Continue to Push, etc.).

**Intended behavior:**
- Prefer **US** CJ warehouses with real sellable stock (`queryByVid`).
- **China fulfillment off** unless `allow_china_fulfillment` / gated path — Paul waiting on China sample (~2–3 weeks when discussed). Leave China fulfillment off until he says otherwise.
- Variation listings: sizes/colors/photos; stock + price auto-sync from CJ API.
- Push to eBay as **draft / Inactive** (mobile-visible), not Active, unless he asks Active.
- Place: warehouse with real stock; unpaid CJ orders → Paul pays in CJ app with debit (wallet top-up was too slow). Floor pushes order; he pays on CJ for tests.
- Active publish gate: require **US shippable stock**.
- Shipping quotes: must use CJ freight; Paul repeatedly hit “not quoting shipping.”

**Open / careful:**
- Do **not** cancel eBay or CJ orders unless Paul asks.
- Amazon dropship: skeleton/checklist existed; **live publish not ready**.
- Sync US stock before flipping things Active.
- Some Floor DS rows still showed stock 0 while CJ had stock — #644 addressed US sellable qty; re-check if he reports it again.
- Labels: he wants **Open Box** branding / return address behavior clarified with CJ (not warehouse name on label).

### C. Receive / System 2 catalog enrich (many PRs #626–#659)

Long push to make carton scan → correct product, stock photo, and Floor retail price:

- Identify first; carton finish in query; reject wrong family / wrong finish / voltage-as-model (#659).
- Stock photos: MAIN hero, reject sibling finishes (e.g. white vs bronze), carton-match shape (round lantern vs rectangular).
- Pricing: Floor Unit Retail from catalog/model — Paul hates 50%+ slash / “too low vs retail.”
- Gemini Google Search used in some paths; later “System 2” enrich without Gemini Google for ask in places — read current receive code, don’t assume.
- AI scan timeouts (~20s), auto-scan, manifesto matchers (UPC then model).

**Still sensitive:** wrong photos, wrong prices, wrong family hits. Prefer agent-eyes on receive before claiming fixed.

### D. eBay listing ops / inventory truth

- Sports-card Ungraded descriptors fixed (**#650**).
- Mass “ended” listings often were **sales (Completed)**, not accidental ends.
- Stock proof for listing: `received_at` + photos + receive log − sales — **not** raw Floor available.
- When he says list inventory: only **receive-verified** candidates; revise/end overstated Trading qty (Inventory API qty ≠ Trading qty — use `reviseTradingFixedPrice` when needed).
- Foster Grant glasses example: already Active; list missing with proof.
- Blockers seen: DNS / unit_dns, girth, dim-weight, wine, eBay policy “improper words,” occasional eBay 500.

### E. Payout request workflow (**#633**+)

Jacob/Brooke: request from Floor → Paul reviews in Floor → Paul tells Steve → staff confirm got paid → **Paul marks paid (final)**.  
Notify Paul in Floor, **not** Steve. Paul is always the final Mark paid step.

### F. Storefront (`openbox-store-web`)

Bordeaux & gold redesign shipped earlier in this agent lineage (PR #3 era). Multi-SKU checkout landed on inventory side (#595 era). Follow-ups included category thumbnails, deal wheel, free-shipping banner, phone layout — may still have polish debt. Prefer eyes on live store if he complains about photos/categories again.

### G. Agent eyes / location audit

- Agent eyes runner on master (~PR #601 era); cloud secrets for Floor login.
- Location audit spreadsheet: mock artifacts under `/opt/cursor/artifacts/` (`Location-audit-MOCK.*`). Full store audit was planned (receive+receipts reconcile) — don’t invent stock without that plan if he asks again.
- Stock-photo pilot samples also under artifacts.

### H. Other Floor ops

- Auto-bundle same-buyer open orders (**#642**).
- Double-sell / missing SKU hunts, giveaways, label swaps — case-by-case; verify via receive/receipts before declaring double-sell.
- Partial refunds ≠ voided sales.

---

## Recent releases (Dec 16, 2026 UTC)

| When | What |
|------|------|
| After **#659** merge | Release now on `9d1c0e4d` (receive voltage-as-model fix) |
| After **#660** merge | Release now on `e93d6d6b` (Tickets under More) — **includes #659** |

So prod should have Tickets UI + receive fix + prior master. Confirm migration for `desk_tickets` if RPCs fail live.

---

## Phone nav (current intended)

Bottom bar: **Inventory · Receive · Register · Orders · Locations · More**  
(+ Commission for Jacob/Brooke; Returns for admin in some configs)

**More** includes: Audit, Tickets (and admin money/channels clutter under Other as before).  
Staff More: Audit, Tickets, Settings (+ Safe/Receipts for cash staff).

Desktop sidebar unchanged: Tickets under **Stock**.

---

## Key files to know

| Area | Paths |
|------|--------|
| Tickets | `apps/admin/src/TicketsPage.tsx`, `tickets.css`, `supabase/migrations/20261231172000_desk_tickets.sql` |
| Phone nav | `apps/admin/src/deskNav.ts`, `appMode/AppModeShell.tsx`, `appMode/AppMore.tsx` |
| Dropship | `apps/admin/src/dropship/*`, `netlify/lib/*dropship*`, CJ place/stock scripts |
| Receive | receive pages + System 2 / identify / carton-match in admin + cloud functions |
| Payouts | `portal_payout_requests*`, Home / StaffPayoutActions / PayoutRequestQueue |
| Eyes | `scripts/agent-eyes.mjs`, `ops/agent-eyes/` |

---

## Open / next (Paul’s likely priorities)

1. **China sample** — wait ~2–3 weeks; keep China fulfillment gated/off.  
2. **US stock sync** before Active DS listings.  
3. **Amazon dropship** — not ready for live publish.  
4. **Tickets in prod** — smoke-test after Release; fix if migration missing.  
5. **Receive photo/price** — still the most complained-about daily path; use eyes.  
6. **CJ shipping quotes / labels / Open Box return address** — confirm still OK after #644 era.  
7. **Don’t cancel** marketplace or CJ orders unless asked.  
8. If he asks to **list inventory**: receive+photo+proven on-hand only; revise overstated Trading qty.

---

## Working style with Paul

- Prefer short status + links (PR numbers).  
- When he says **plan first**, plan and stop. When he says **Go / do it / release**, execute.  
- He uses one long cloud agent thread across many domains (store, receive, dropship, payouts, tickets). Don’t drop unfinished threads — keep a checklist.  
- `gh workflow run` 403 ≠ failed release — check Actions.  
- For UI bugs: **agent eyes**, not code-only guesses.

---

## Prompt you can paste to a new agent

```text
Continue Floor work for Paul (Lordsleezy/inventory). Read ops/HANDOFF-paul-cloud-agent-2026-12-16.md and AGENTS.md first.

Current master has Tickets (#658) under phone More (#660), big Receive/System2 push, dropship US-stock/China-gate (#644), payout request workflow (#633). Do not cancel eBay/CJ orders. China fulfillment stays off until Paul says otherwise. Release only when he asks (Release now). Use agent eyes for Floor UI. Ask nothing you can decide from the handoff + code.
```

---

## Transcript / continuity

Long agent transcript (this lineage):  
`/tmp/cursor/cloud-agent-transcripts/**/bc-01a24f17-4331-72ca-8824-ad49d1dbb543/transcript.json`  

Search it for SKUs, CJ, tickets, receive, payouts — don’t read linearly (very large).

---

*Written 2026-12-16 for handoff. Update this file when a major thread closes or Paul changes a standing rule.*
