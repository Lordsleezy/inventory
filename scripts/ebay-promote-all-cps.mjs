/**
 * Put every live eBay listing into a Promoted Listings Standard (CPS) campaign
 * at a fixed ad rate. Seller is only charged when an item sells via the ad.
 *
 * Requires sell.marketing on the selling-account OAuth token (and Promoted
 * Listings campaign access on the eBay app keyset). Seller must be ELIGIBLE
 * for PROMOTED_LISTINGS_STANDARD.
 *
 *   node --experimental-strip-types scripts/ebay-promote-all-cps.mjs
 *   node --experimental-strip-types scripts/ebay-promote-all-cps.mjs --apply
 *   node --experimental-strip-types scripts/ebay-promote-all-cps.mjs --apply --rate=10.0
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { ebayFetchAccount, resolveEbayAccount } from "../netlify/lib/ebay-accounts.mjs";
import { marketplaceIdFromEnv } from "../netlify/lib/ebay-env.mjs";

const APPLY = process.argv.includes("--apply");
const rateArg = process.argv.find((a) => a.startsWith("--rate="));
const BID = String(rateArg ? rateArg.split("=")[1] : "10.0");
const PACE_MS = 300;
const CHUNK = 50;
const market = marketplaceIdFromEnv();
const CAMPAIGN_NAME = `Floor storewide CPS ${BID}%`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function on(v) {
  return Boolean(v);
}

async function loadListings(sb, storeId) {
  const out = [];
  let from = 0;
  const page = 1000;
  for (;;) {
    const { data, error } = await sb
      .from("listings")
      .select("sku,listing_id")
      .eq("store_id", storeId)
      .eq("channel", "ebay")
      .eq("status", "listed")
      .not("listing_id", "is", null)
      .range(from, from + page - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < page) break;
    from += page;
  }
  return out;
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

async function createRulesCampaign(account) {
  const startDate = new Date(Date.now() + 60_000).toISOString();
  const body = {
    marketplaceId: market,
    campaignName: CAMPAIGN_NAME,
    startDate,
    fundingStrategy: {
      fundingModel: "COST_PER_SALE",
      adRateStrategy: "FIXED",
      bidPercentage: BID,
    },
    // All fixed-price conditions; auto-add future inventory that matches.
    campaignCriterion: {
      autoSelectFutureInventory: on(1),
      criterionType: "INVENTORY_PARTITION",
      selectionRules: [
        {
          listingConditionIds: ["1000", "2000", "2500", "3000"],
        },
      ],
    },
  };

  // ebayFetchAccount may not surface Location; call through and parse campaign id.
  const created = await ebayFetchAccount(account, "POST", "/sell/marketing/v1/ad_campaign", body);
  if (created?.campaignId) return created;
  // Some responses are empty 201 — look up by name.
  const found = await ebayFetchAccount(
    account,
    "GET",
    `/sell/marketing/v1/ad_campaign/get_campaign_by_name?campaign_name=${encodeURIComponent(CAMPAIGN_NAME)}`,
  );
  return found;
}

async function createKeyCampaign(account) {
  const startDate = new Date(Date.now() + 60_000).toISOString();
  await ebayFetchAccount(account, "POST", "/sell/marketing/v1/ad_campaign", {
    marketplaceId: market,
    campaignName: CAMPAIGN_NAME,
    startDate,
    fundingStrategy: {
      fundingModel: "COST_PER_SALE",
      adRateStrategy: "FIXED",
      bidPercentage: BID,
    },
  });
  return ebayFetchAccount(
    account,
    "GET",
    `/sell/marketing/v1/ad_campaign/get_campaign_by_name?campaign_name=${encodeURIComponent(CAMPAIGN_NAME)}`,
  );
}

async function bulkCreateAds(account, campaignId, listingIds) {
  let ok = 0;
  let fail = 0;
  const errors = [];
  for (let i = 0; i < listingIds.length; i += CHUNK) {
    const chunk = listingIds.slice(i, i + CHUNK);
    try {
      if (!APPLY) {
        ok += chunk.length;
        continue;
      }
      const res = await ebayFetchAccount(
        account,
        "POST",
        `/sell/marketing/v1/ad_campaign/${encodeURIComponent(campaignId)}/bulk_create_ads_by_listing_id`,
        {
          requests: chunk.map((listingId) => ({
            listingId: String(listingId),
            bidPercentage: BID,
          })),
        },
      );
      for (const row of res?.responses || []) {
        if (row.statusCode >= 200 && row.statusCode < 300) ok++;
        else {
          fail++;
          errors.push({
            listingId: row.listingId,
            statusCode: row.statusCode,
            error: row.errors?.[0]?.message || row.message,
          });
        }
      }
      if (!res?.responses) ok += chunk.length;
    } catch (err) {
      fail += chunk.length;
      errors.push({
        chunk: chunk.slice(0, 3),
        error: err?.body?.errors?.[0]?.message || err?.message || String(err),
      });
    }
    await sleep(PACE_MS);
  }
  return { ok, fail, errors };
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;
  const account = await resolveEbayAccount(storeId, { role: "selling" });
  const listings = await loadListings(sb, storeId);
  const listingIds = [...new Set(listings.map((r) => String(r.listing_id)).filter(Boolean))];

  let eligibility;
  try {
    eligibility = await ebayFetchAccount(
      account,
      "GET",
      `/sell/account/v1/advertising_eligibility?program_types=PROMOTED_LISTINGS_STANDARD&marketplace_id=${market}`,
    );
  } catch (err) {
    eligibility = { error: err?.message || String(err) };
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        bidPercentage: BID,
        listings: listingIds.length,
        eligibility,
      },
      null,
      2,
    ),
  );

  let campaigns;
  try {
    campaigns = await getCampaigns(account);
  } catch (err) {
    console.error(
      JSON.stringify(
        {
          ok: on(0),
          error: err?.message || String(err),
          hint:
            "Selling account cannot call ad_campaign (403). Reconnect ikonikdeals2026 in Admin → Connections (selling) after confirming the eBay developer app keyset includes sell.marketing / Promoted Listings. Seller Hub → Marketing → Promoted Listings also works for a 10% fixed CPS campaign covering the store.",
        },
        null,
        2,
      ),
    );
    process.exit(2);
  }

  const existing =
    campaigns.find(
      (c) =>
        String(c.campaignName) === CAMPAIGN_NAME &&
        /RUNNING|PENDING|SCHEDULED/i.test(String(c.campaignStatus || "")),
    ) || null;

  console.log(
    JSON.stringify(
      {
        existingCampaigns: campaigns.map((c) => ({
          id: c.campaignId,
          name: c.campaignName,
          status: c.campaignStatus,
          funding: c.fundingStrategy?.fundingModel,
          bid: c.fundingStrategy?.bidPercentage,
        })),
        reuse: existing?.campaignId || null,
      },
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log(JSON.stringify({ wouldCreate: !existing, wouldAddAds: listingIds.length }, null, 2));
    return;
  }

  let campaign = existing;
  if (!campaign) {
    try {
      campaign = await createRulesCampaign(account);
      console.log("created_rules_campaign", campaign?.campaignId || campaign);
      // Rules-based campaign auto-selects matching inventory — done.
      if (campaign?.campaignId) {
        console.log(
          JSON.stringify(
            {
              ok: on(1),
              mode: "rules",
              campaignId: campaign.campaignId,
              bidPercentage: BID,
              autoSelectFutureInventory: on(1),
            },
            null,
            2,
          ),
        );
        return;
      }
    } catch (err) {
      console.error("rules_campaign_fail", err?.body?.errors?.[0]?.message || err?.message || err);
      campaign = await createKeyCampaign(account);
      console.log("created_key_campaign", campaign?.campaignId || campaign);
    }
  }

  const campaignId = campaign?.campaignId;
  if (!campaignId) throw new Error("missing_campaign_id");

  const ads = await bulkCreateAds(account, campaignId, listingIds);
  console.log(
    JSON.stringify(
      {
        ok: ads.fail === 0,
        mode: "key",
        campaignId,
        bidPercentage: BID,
        adsOk: ads.ok,
        adsFail: ads.fail,
        errors: ads.errors.slice(0, 40),
      },
      null,
      2,
    ),
  );
  if (ads.fail) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
