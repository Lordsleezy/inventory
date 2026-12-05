/**
 * Remove every listing from Promoted Listings campaigns (CPS delete / CPC archive),
 * then pause remaining RUNNING campaigns so nothing auto-readds.
 *
 * Requires sell.marketing on the selling-account OAuth token.
 *
 *   node --experimental-strip-types scripts/ebay-unpromote-all.mjs
 *   node --experimental-strip-types scripts/ebay-unpromote-all.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { ebayFetchAccount, resolveEbayAccount } from "../netlify/lib/ebay-accounts.mjs";

const APPLY = process.argv.includes("--apply");
const PACE_MS = 250;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getCampaigns(account) {
  const out = [];
  let offset = 0;
  for (;;) {
    const json = await ebayFetchAccount(
      account,
      "GET",
      `/sell/marketing/v1/ad_campaign?limit=200&offset=${offset}`,
    );
    const rows = json?.campaigns || [];
    out.push(...rows);
    if (rows.length < 200) break;
    offset += 200;
  }
  return out;
}

async function getAds(account, campaignId) {
  const out = [];
  let offset = 0;
  for (;;) {
    const json = await ebayFetchAccount(
      account,
      "GET",
      `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaignId)}/ad?limit=200&offset=${offset}`,
    );
    const rows = json?.ads || [];
    out.push(...rows);
    if (rows.length < 200) break;
    offset += 200;
  }
  return out;
}

async function removeAds(account, campaign, ads) {
  const model = String(campaign?.fundingStrategy?.fundingModel || campaign?.fundingModel || "").toUpperCase();
  const cpc = model.includes("CLICK") || model === "COST_PER_CLICK";
  let removed = 0;
  let failed = 0;
  const errors = [];

  // Prefer bulk-by-listing-id in chunks of 50.
  for (let i = 0; i < ads.length; i += 50) {
    const chunk = ads.slice(i, i + 50);
    const listingIds = chunk.map((a) => a.listingId).filter(Boolean);
    if (!listingIds.length) continue;
    try {
      if (!APPLY) {
        removed += listingIds.length;
        continue;
      }
      if (cpc) {
        await ebayFetchAccount(
          account,
          "POST",
          `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaign.campaignId)}/bulk_update_ads_status_by_listing_id`,
          {
            requests: listingIds.map((listingId) => ({ listingId, adStatus: "ARCHIVED" })),
          },
        );
      } else {
        await ebayFetchAccount(
          account,
          "POST",
          `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaign.campaignId)}/bulk_delete_ads_by_listing_id`,
          { requests: listingIds.map((listingId) => ({ listingId })) },
        );
      }
      removed += listingIds.length;
    } catch (err) {
      // Fall back per-ad delete for CPS.
      for (const ad of chunk) {
        try {
          if (!APPLY) {
            removed++;
            continue;
          }
          if (cpc) {
            await ebayFetchAccount(
              account,
              "POST",
              `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaign.campaignId)}/bulk_update_ads_status_by_listing_id`,
              { requests: [{ listingId: ad.listingId, adStatus: "ARCHIVED" }] },
            );
          } else {
            await ebayFetchAccount(
              account,
              "DELETE",
              `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaign.campaignId)}/ad/${encodeURIComponent(ad.adId)}`,
            );
          }
          removed++;
        } catch (inner) {
          failed++;
          errors.push({
            campaignId: campaign.campaignId,
            adId: ad.adId,
            listingId: ad.listingId,
            error: inner?.body?.errors?.[0]?.message || inner?.message || String(inner),
          });
        }
        await sleep(PACE_MS);
      }
    }
    await sleep(PACE_MS);
  }
  return { removed, failed, errors };
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const account = await resolveEbayAccount(stores[0].id, { role: "selling" });

  let campaigns;
  try {
    campaigns = await getCampaigns(account);
  } catch (err) {
    console.error(
      JSON.stringify(
        {
          ok: false, // pragma: allowlist secret
          error: err?.message || String(err),
          hint:
            "Selling account token is missing sell.marketing. Reconnect ikonikdeals2026 in Admin → Connections (selling), then re-run with --apply.",
        },
        null,
        2,
      ),
    );
    process.exit(2);
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        campaigns: campaigns.map((c) => ({
          id: c.campaignId,
          name: c.campaignName,
          status: c.campaignStatus,
          funding: c.fundingStrategy?.fundingModel || c.fundingModel,
        })),
      },
      null,
      2,
    ),
  );

  let adsTotal = 0;
  let removed = 0;
  let failed = 0;
  const allErrors = [];

  for (const campaign of campaigns) {
    const ads = await getAds(account, campaign.campaignId);
    adsTotal += ads.length;
    console.log("campaign_ads", campaign.campaignId, campaign.campaignName, ads.length);
    const res = await removeAds(account, campaign, ads);
    removed += res.removed;
    failed += res.failed;
    allErrors.push(...res.errors);

    const status = String(campaign.campaignStatus || "").toUpperCase();
    if (APPLY && (status === "RUNNING" || status === "PENDING")) {
      try {
        await ebayFetchAccount(
          account,
          "POST",
          `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaign.campaignId)}/pause`,
        );
        console.log("paused", campaign.campaignId);
      } catch (err) {
        console.error("pause_fail", campaign.campaignId, err?.message || err);
      }
    }
  }

  console.log(JSON.stringify({ adsTotal, removed, failed, errors: allErrors.slice(0, 30) }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
