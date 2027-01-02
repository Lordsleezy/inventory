import { ebayOrderState, readEbayOrderPages } from './ebay-order-state.mjs';
import { createHash } from "node:crypto";
import { assertBundlePush, bundleMainSku } from "./bundle-gate.mjs";
import { requireEnv, serviceClient } from "./server.mjs";
import {
  EBAY_OAUTH_SCOPES,
  ebayHosts,
  ebayItemViewUrl,
  ebayOrderViewUrl,
  ebayRuName,
  ebayDisabled,
  ebayOrdersOnly,
  ebayListingAllowed,
  marketplaceIdFromEnv,
  requireEbayEnabled,
  requireEbayListingEnabled,
} from "./ebay-env.mjs";
import { formatEbayError, locationKey } from "./ebay-errors.mjs";
import { publicPhotoUrl } from "./ebay-photos.mjs";
import { cameraFirstRows } from "./ebay-listing-identity.mjs";
import { composeChannelDescription, parseListingSpecs } from "./listing-copy.mjs";
import { ebayDescription, ebayIdentifiers } from "./ebay-product.mjs";
import { appendClearanceFooter } from "./ebay-listing-standards.mjs";
import { assertEbayListable } from "./ebay-exclusion.mjs";
import { ebayInventoryQuantityBody, ebayOfferQuantityBody, orderLineQty, saleLeavesStock } from "./channel-qty-sync.mjs";
import { shippablePackage } from "./ebay-package.mjs";
import { confirmCatalogVisual, matchCatalogPhoto } from "./ebay-catalog-photo.mjs";
import { ebayModelValue, parseMeasure, specInches } from "./ebay-aspects.mjs";
import { listingMeasures, prepareUnitAspects, prepareUnitCondition } from "./ebay-catalog.mjs";
import { floorLog, redact, setTrace } from "./floor-log.mjs";
import { ebayBuyerFillPatch, ebayFeeCents, ebayOrderAmounts, ebayOrderIsLocalPickup, ebayShipTo } from "./ebay-price.mjs";
import { ebayLineRepair, ebayLotSkus, orderRefundAmountCents, planEbayOrderLines, refundScope } from "../../shared/ebay-order-lines.mjs";
import { fulfillmentPath, ordersWithShipment, trackingPatch } from "./ebay-shipment.mjs";
import { compactTracking } from "./tracking-extract.mjs";
import { isDropshipSku } from "./dropship/types.mjs";
import { resolveFloorSku } from "./floor-sku.mjs";

export { ebayOrderIsLocalPickup };
import {
  addFixedPriceItem,
  compactShippingCatalog,
  endTradingItem,
  ensureListingStoreCategories,
  getSellerOrders,
  getSellerUsername,
  getShippingServiceDetails,
  pickApplianceShipping,
  attachListingSku,
  getTradingItem,
  tradingConditionId,
  tradingOrderIsSale,
  tradingOrderToIngest,
} from "./ebay-trading.mjs";
import {
  accountAllowsListing,
  disconnectEbayAccount,
  ebayFetchAccount,
  listEbayAccounts,
  loadEbayAccount,
  resolveEbayAccount,
  userTokenForAccount,
  ebayAccountFeedsFloorOrders,
} from "./ebay-accounts.mjs";
import { applyBuyerPaysReturnPolicy, buyerPaysReturnPolicyBody, ensureBusinessPolicies } from "./ebay-policies.mjs";

export { EBAY_OAUTH_SCOPES, ebayHosts, ebayItemViewUrl, ebayOrderViewUrl, ebayRuName, formatEbayError, getSellerUsername };
export { listEbayAccounts, resolveEbayAccount, loadEbayAccount };

export function marketplaceId() {
  return marketplaceIdFromEnv();
}

function basicAuth() {
  return Buffer.from(`${requireEnv("EBAY_CLIENT_ID")}:${requireEnv("EBAY_CLIENT_SECRET")}`).toString("base64");
}

export async function exchangeEbayCode(code) {
  requireEbayEnabled();
  const { api } = ebayHosts(process.env.EBAY_ENV);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: ebayRuName(process.env.EBAY_RU_NAME),
  });
  const res = await fetch(`${api}/identity/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${basicAuth()}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error_description || json.error || "ebay_token_failed");
  return json;
}

/** @deprecated Prefer resolveEbayAccount / listEbayAccounts. Returns a connection-shaped row. */
export async function loadEbayConnection(storeId, hint = {}) {
  const account = await resolveEbayAccount(storeId, hint);
  return {
    store_id: storeId,
    provider: "ebay",
    status: account.status,
    account_label: account.username,
    token_ciphertext: account.token_ciphertext,
    refresh_ciphertext: account.refresh_ciphertext,
    scopes: account.scopes,
    expires_at: account.expires_at,
    last_error: account.last_error,
    connected_at: account.connected_at,
    ebay_account_id: account.id,
    role: account.role,
    _account: account,
  };
}

export async function userToken(storeId, hint = {}) {
  const account = hint._account || (await resolveEbayAccount(storeId, hint));
  return userTokenForAccount(account);
}

/** REST call as a specific account (or selling/default). */
export async function ebayFetch(storeId, method, path, body, hint = {}) {
  const account = hint._account || (await resolveEbayAccount(storeId, hint));
  return ebayFetchAccount(account, method, path, body);
}

async function quietGet(storeId, path) {
  try {
    return await ebayFetch(storeId, "GET", path);
  } catch (err) {
    return { _error: err instanceof Error ? err.message : String(err), _status: err.status || null, _body: err.body || null };
  }
}

async function inspectOfferChain(storeId, sku, offerId, loc, policies) {
  const [location, item, offer, payment, returns, fulfillment] = await Promise.all([
    quietGet(storeId, `/sell/inventory/v1/location/${loc}`),
    quietGet(storeId, `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`),
    offerId ? quietGet(storeId, `/sell/inventory/v1/offer/${offerId}`) : Promise.resolve(null),
    quietGet(storeId, `/sell/account/v1/payment_policy/${policies.payment}`),
    quietGet(storeId, `/sell/account/v1/return_policy/${policies.returnP}`),
    quietGet(storeId, `/sell/account/v1/fulfillment_policy/${policies.fulfillment}`),
  ]);
  const snapshot = {
    locationKey: loc,
    locationStatus: location?.merchantLocationStatus,
    locationTypes: location?.locationTypes,
    sku: item?.sku || sku,
    condition: item?.condition,
    conditionId: item?.conditionId ?? null,
    quantity: item?.availability?.shipToLocationAvailability?.quantity,
    distributions: item?.availability?.shipToLocationAvailability?.availabilityDistributions,
    pickup: item?.availability?.pickupAtLocationAvailability,
    package: item?.packageWeightAndSize,
    aspects: item?.product?.aspects,
    offerId,
    offerStatus: offer?.status,
    offerCategory: offer?.categoryId,
    offerLocation: offer?.merchantLocationKey,
    offerPolicies: offer?.listingPolicies,
    paymentPolicy: payment?.paymentPolicyId || payment?._error,
    returnPolicy: returns?.returnPolicyId || returns?._error,
    fulfillmentPolicy: fulfillment?.fulfillmentPolicyId || fulfillment?._error,
    fulfillmentPickup: fulfillment?.localPickup,
    fulfillmentShipping: fulfillment?.shippingOptions,
    offerErrors: offer?.errors || offer?.warnings,
    locationError: location?._error,
    itemError: item?._error,
  };
  console.log("ebay_offer_chain", JSON.stringify(snapshot));
  await floorLog({
    storeId,
    sku,
    level: "error",
    event: "ebay.offer_chain",
    message: `inspect ${sku}`,
    detail: snapshot,
  });
  return `chain: ${JSON.stringify(snapshot)}`;
}

async function listOffersForSku(storeId, sku) {
  const market = marketplaceId();
  try {
    const json = await ebayFetch(
      storeId,
      "GET",
      `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}&marketplace_id=${market}&limit=100`,
    );
    return json?.offers || [];
  } catch (err) {
    if (err.status === 404) return [];
    throw err;
  }
}

function flattenAspects(aspects) {
  const out = {};
  if (!aspects || typeof aspects !== "object") return out;
  for (const [name, value] of Object.entries(aspects)) {
    out[name] = Array.isArray(value) ? value.join(", ") : value == null ? "" : String(value);
  }
  return out;
}

/** Live GET of what eBay has for a SKU (inventory item + offer). */
export async function inspectLiveSku(storeId, sku) {
  const sb = serviceClient();
  const { data: row } = await sb
    .from("listings")
    .select("listing_id, offer_id, status")
    .eq("store_id", storeId)
    .eq("sku", sku)
    .eq("channel", "ebay")
    .maybeSingle();
  const item = await quietGet(storeId, `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`);
  let offers = [];
  let offerError = null;
  try {
    offers = await listOffersForSku(storeId, sku);
  } catch (err) {
    offerError = err instanceof Error ? err.message : String(err);
  }
  if (row?.offer_id && !offers.some((o) => String(o.offerId) === String(row.offer_id))) {
    const one = await quietGet(storeId, `/sell/inventory/v1/offer/${row.offer_id}`);
    if (one && !one._error) offers = [one, ...offers];
    else if (one?._error) offerError = offerError || one._error;
  }
  const live =
    offers.find((o) => String(o.status || "").toUpperCase() === "PUBLISHED") || offers[0] || null;
  const listingId =
    live?.listing?.listingId || live?.listingId || row?.listing_id || null;
  const product = item?.product || {};
  return {
    sku,
    listingId,
    offerId: live?.offerId || row?.offer_id || null,
    floorStatus: row?.status || null,
    offerStatus: live?.status || null,
    title: product.title || null,
    price: live?.pricingSummary?.price || null,
    quantity: live?.availableQuantity ?? null,
    condition: item?.condition || null,
    conditionDescription: item?.conditionDescription || null,
    categoryId: live?.categoryId || null,
    photos: product.imageUrls || [],
    aspects: flattenAspects(product.aspects),
    rawAspects: product.aspects && typeof product.aspects === "object" ? product.aspects : {},
    viewUrl: ebayItemViewUrl(listingId),
    itemError: item?._error || null,
    offerError,
  };
}

async function deleteOffer(storeId, offerId) {
  try {
    await ebayFetch(storeId, "DELETE", `/sell/inventory/v1/offer/${offerId}`);
  } catch (err) {
    if (err.status === 404 || /25713|not available|not found/i.test(err.message)) return;
    throw err;
  }
}

/** Read-only: the published eBay offer for this SKU on the selling account, or null. */
export async function ebayPublishedListingForSku(storeId, sku) {
  const offers = await listOffersForSku(storeId, sku);
  const live = offers.find(
    (row) => String(row.status || "").toUpperCase() === "PUBLISHED" && (row.listing?.listingId || row.listingId),
  );
  if (!live) return null;
  const listingId = live.listing?.listingId || live.listingId;
  return { offerId: live.offerId, listingId, url: `https://www.ebay.com/itm/${listingId}` };
}

async function resetUnpublishedOffers(storeId, sku) {
  const offers = await listOffersForSku(storeId, sku);
  console.log(
    "ebay_existing_offers",
    JSON.stringify(
      offers.map((row) => ({
        offerId: row.offerId,
        status: row.status,
        listingId: row.listing?.listingId || row.listingId || null,
        location: row.merchantLocationKey,
        policies: row.listingPolicies,
      })),
    ),
  );
  const live = offers.find(
    (row) =>
      String(row.status || "").toUpperCase() === "PUBLISHED" && (row.listing?.listingId || row.listingId),
  );
  if (live) return live;
  for (const row of offers) {
    console.log("ebay_delete_stale_offer", JSON.stringify({ offerId: row.offerId, status: row.status }));
    await deleteOffer(storeId, row.offerId);
  }
  return null;
}

async function ensureLocation(storeId, { forPickup = false } = {}) {
  const key = locationKey(storeId);
  // STORE is required for local-pickup inventory availability; keep WAREHOUSE for ship listings.
  const locationTypes = forPickup ? ["STORE", "WAREHOUSE"] : ["WAREHOUSE"];
  const body = {
    name: "Open Box Industries",
    merchantLocationStatus: "ENABLED",
    locationTypes,
    location: {
      address: {
        addressLine1: process.env.EBAY_LOCATION_LINE1 || "3125 Penryn Rd",
        addressLine2: process.env.EBAY_LOCATION_LINE2 || "Suite 320",
        city: process.env.EBAY_LOCATION_CITY || "Penryn",
        stateOrProvince: process.env.EBAY_LOCATION_REGION || "CA",
        postalCode: process.env.EBAY_LOCATION_POSTAL || "95663",
        country: process.env.EBAY_LOCATION_COUNTRY || "US",
      },
    },
  };
  let existing = null;
  try {
    existing = await ebayFetch(storeId, "GET", `/sell/inventory/v1/location/${key}`);
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  const existingTypes = (existing?.locationTypes || []).map((t) => String(t).toUpperCase());
  const needsTypeUpdate =
    forPickup && existing && !existingTypes.includes("STORE");
  const existingAddr = existing?.location?.address || {};
  const nextAddr = body.location.address;
  const needsAddressUpdate =
    existing &&
    (String(existingAddr.postalCode || "") !== String(nextAddr.postalCode || "") ||
      String(existingAddr.addressLine1 || "") !== String(nextAddr.addressLine1 || "") ||
      String(existingAddr.addressLine2 || "") !== String(nextAddr.addressLine2 || ""));
  if (needsAddressUpdate || needsTypeUpdate) {
    try {
      await ebayFetch(storeId, "POST", `/sell/inventory/v1/location/${key}/update_location_details`, {
        name: body.name,
        phone: process.env.EBAY_LOCATION_PHONE || "+12799770722",
        locationTypes: body.locationTypes,
        location: body.location,
      });
    } catch (err) {
      console.log("ebay_location_update", err instanceof Error ? err.message : String(err));
    }
  }
  if (!existing) {
    try {
      await ebayFetch(storeId, "POST", `/sell/inventory/v1/location/${key}`, body);
    } catch (err) {
      if (!/already exists|duplicate/i.test(err.message)) throw err;
    }
  }
  try {
    await ebayFetch(storeId, "POST", `/sell/inventory/v1/location/${key}/enable`);
  } catch (err) {
    if (!/already|enabled/i.test(err.message)) {
      console.log("ebay_location_enable", err instanceof Error ? err.message : String(err));
    }
  }
  const ready = await ebayFetch(storeId, "GET", `/sell/inventory/v1/location/${key}`);
  if (String(ready?.merchantLocationStatus || "").toUpperCase() !== "ENABLED") {
    throw new Error(
      `eBay merchant location ${key} is ${ready?.merchantLocationStatus || "missing"}, not ENABLED. ${formatEbayError(ready)}`,
    );
  }
  return key;
}

async function listPolicies(storeId, kind) {
  const market = marketplaceId();
  const json = await ebayFetch(storeId, "GET", `/sell/account/v1/${kind}_policy?marketplace_id=${market}`);
  return json?.[`${kind}Policies`] || json?.policies || [];
}

function policyIdOf(row, kind) {
  return row?.[`${kind}PolicyId`] || row?.policyId || row?.id || null;
}

function hasSellingPolicyProgram(json) {
  const programs = json?.programs || [];
  return programs.some((p) => String(p.programType || p.program || p) === "SELLING_POLICY_MANAGEMENT");
}

async function optInToSellingPolicies(storeId) {
  try {
    const current = await ebayFetch(storeId, "GET", "/sell/account/v1/program/get_opted_in_programs");
    if (hasSellingPolicyProgram(current)) return;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/not found|no program|opted.in/i.test(message)) {
      // Still try opt-in; empty sandbox accounts often 404 this GET.
      console.log("ebay_list_programs", message);
    }
  }
  try {
    await ebayFetch(storeId, "POST", "/sell/account/v1/program/opt_in", {
      programType: "SELLING_POLICY_MANAGEMENT",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/already opted|already enrolled|duplicate/i.test(message)) return;
    throw err;
  }
}

function isPickupOnlyPolicy(policy) {
  if (!policy?.localPickup) return false;
  const services = (policy.shippingOptions || []).flatMap((opt) => opt?.shippingServices || []);
  return services.length === 0 && !policy.freightShipping;
}

function pickupOnlyBody(market, name = "Floor pickup") {
  // Account API: pickup-only is valid (no shippingOptions / handlingTime). Flat-rate codes are for shipped items.
  return {
    name,
    marketplaceId: market,
    categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }],
    localPickup: true,
    freightShipping: false,
    pickupDropOff: false,
    globalShipping: false,
  };
}

function shippingPolicyBody(market, name, service) {
  const flat = (service.serviceTypes || []).some((t) => /^flat$/i.test(t));
  return {
    ...pickupOnlyBody(market, name),
    handlingTime: { value: 2, unit: "DAY" },
    shippingOptions: [
      {
        optionType: "DOMESTIC",
        costType: flat ? "FLAT_RATE" : "CALCULATED",
        shippingServices: [
          {
            sortOrder: 1,
            shippingServiceCode: service.shippingService,
            ...(service.shippingCarrier ? { shippingCarrierCode: service.shippingCarrier } : {}),
            freeShipping: true,
            ...(flat
              ? {
                  shippingCost: { value: "0.0", currency: "USD" },
                  additionalShippingCost: { value: "0.0", currency: "USD" },
                }
              : {}),
            buyerResponsibleForShipping: false,
            buyerResponsibleForPickup: false,
          },
        ],
      },
    ],
  };
}

async function saveFulfillmentPolicy(storeId, id, body) {
  if (id) {
    const updated = await ebayFetch(storeId, "PUT", `/sell/account/v1/fulfillment_policy/${id}`, body);
    return updated.fulfillmentPolicyId || updated.id || id;
  }
  const created = await ebayFetch(storeId, "POST", "/sell/account/v1/fulfillment_policy", body);
  return created.fulfillmentPolicyId || created.id;
}

async function createFulfillmentPolicy(storeId, market, existing) {
  const name = existing?.name || "Floor pickup";
  const id = existing ? policyIdOf(existing, "fulfillment") : null;
  if (existing && id && isPickupOnlyPolicy(existing)) {
    console.log("ebay_fulfillment_policy", JSON.stringify({ mode: "pickup_only", reused: true }));
    return id;
  }

  try {
    const saved = await saveFulfillmentPolicy(storeId, id, pickupOnlyBody(market, name));
    console.log("ebay_fulfillment_policy", JSON.stringify({ mode: "pickup_only", reused: false }));
    return saved;
  } catch (pickupErr) {
    const pickupMsg = pickupErr instanceof Error ? pickupErr.message : String(pickupErr);
    console.log("ebay_fulfillment_pickup_only", pickupMsg);
    if (!/shipping service|shippingservice|domestic|freight|fulfillment|handling/i.test(pickupMsg)) throw pickupErr;
  }

  const catalog = await getShippingServiceDetails(await userToken(storeId));
  const pick = pickApplianceShipping(catalog);
  console.log(
    "ebay_shipping_services",
    JSON.stringify({
      picked: pick,
      services: compactShippingCatalog(catalog),
    }),
  );
  if (!pick) {
    throw new Error(
      "Pickup-only fulfillment was rejected and eBay returned no valid freight/local-delivery shipping service for US. See ebay_shipping_services in function logs.",
    );
  }
  return saveFulfillmentPolicy(storeId, id, shippingPolicyBody(market, name, pick));
}

async function ensurePaymentPolicy(storeId, market, existing) {
  let id = policyIdOf(existing, "payment");
  let current = existing;
  if (id) {
    try {
      current = await ebayFetch(storeId, "GET", `/sell/account/v1/payment_policy/${id}`);
    } catch {
      current = existing;
    }
  }
  if (id && current?.immediatePay === false) return String(id);
  const body = {
    name: current?.name || "Floor payments",
    marketplaceId: current?.marketplaceId || market,
    categoryTypes: current?.categoryTypes?.length
      ? current.categoryTypes
      : [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }],
    immediatePay: false,
  };
  if (id) {
    const updated = await ebayFetch(storeId, "PUT", `/sell/account/v1/payment_policy/${id}`, body);
    return String(updated.paymentPolicyId || updated.id || id);
  }
  const created = await ebayFetch(storeId, "POST", "/sell/account/v1/payment_policy", body);
  return String(created.paymentPolicyId || created.id);
}

async function ensurePolicies(storeId, accountHint = {}) {
  // Prefer the named OBI business policies on the selling account.
  try {
    const selling = await resolveEbayAccount(storeId, { role: "selling", ...accountHint });
    if (selling.role === "selling") {
      if (selling.payment_policy_id && selling.return_policy_id && selling.fulfillment_policy_id) {
        const applied = await applyBuyerPaysReturnPolicy(selling);
        if (applied.returnPolicyId && applied.returnPolicyId !== selling.return_policy_id) {
          await serviceClient().from("ebay_accounts").update({
            return_policy_id: applied.returnPolicyId,
            updated_at: new Date().toISOString(),
          }).eq("id", selling.id);
        }
        return {
          payment: selling.payment_policy_id,
          returnP: applied.returnPolicyId || selling.return_policy_id,
          fulfillment: selling.fulfillment_policy_id,
        };
      }
      return ensureBusinessPolicies(selling);
    }
  } catch (err) {
    if (err.code !== "ebay_not_connected" && err.code !== "ebay_account_not_found") throw err;
  }
  const market = marketplaceId();
  await optInToSellingPolicies(storeId);
  const payments = await listPolicies(storeId, "payment");
  const returns = await listPolicies(storeId, "return");
  const fulfillments = await listPolicies(storeId, "fulfillment");

  let returnP = policyIdOf(returns[0], "return");
  const payment = await ensurePaymentPolicy(storeId, market, payments[0]);
  if (returnP && returns[0]?.returnsAccepted === false) {
    const updated = await ebayFetch(storeId, "PUT", `/sell/account/v1/return_policy/${returnP}`, buyerPaysReturnPolicyBody(market));
    returnP = updated.returnPolicyId || updated.id || returnP;
  }
  if (!returnP) {
    const created = await ebayFetch(storeId, "POST", "/sell/account/v1/return_policy", {
      name: "Floor returns",
      marketplaceId: market,
      categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }],
      returnsAccepted: true,
      returnPeriod: { value: 30, unit: "DAY" },
      refundMethod: "MONEY_BACK",
      returnShippingCostPayer: "BUYER",
    });
    returnP = created.returnPolicyId || created.id;
  }
  const fulfillment = await createFulfillmentPolicy(storeId, market, fulfillments[0]);
  if (!payment || !returnP || !fulfillment) {
    throw new Error("eBay did not return payment, return, and fulfillment policy IDs after create.");
  }
  return { payment, returnP, fulfillment };
}

async function applicationToken() {
  const { api } = ebayHosts(process.env.EBAY_ENV);
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    scope: "https://api.ebay.com/oauth/api_scope",
  });
  const res = await fetch(`${api}/identity/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${basicAuth()}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error_description || json.error || "ebay_app_token_failed");
  return json.access_token;
}

async function categoryId(storeId, query, hint) {
  const market = marketplaceId();
  try {
    const { api } = ebayHosts(process.env.EBAY_ENV);
    const token = await applicationToken();
    const treeRes = await fetch(
      `${api}/commerce/taxonomy/v1/get_default_category_tree_id?marketplace_id=${market}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const tree = await treeRes.json();
    const treeId = tree?.categoryTreeId;
    if (!treeId) return "20713";
    const sugRes = await fetch(
      `${api}/commerce/taxonomy/v1/category_tree/${treeId}/get_category_suggestions?q=${encodeURIComponent(query || hint || "refrigerator")}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const sug = await sugRes.json();
    const rows = sug?.categorySuggestions || [];
    const needle = String(hint || "").toLowerCase();
    const named = needle
      ? rows.find((row) => String(row?.category?.categoryName || "").toLowerCase().includes(needle))
      : null;
    return named?.category?.categoryId || rows[0]?.category?.categoryId || "20713";
  } catch {
    return "20713";
  }
}

async function strictCatalogPhoto(storeId, unit, aspects, imageUrls, hint) {
  return matchCatalogPhoto({
    unit,
    aspects,
    imageUrls,
    fetchJson: (path) => ebayFetch(storeId, "GET", path, undefined, hint),
    visualConfirm: (args) => confirmCatalogVisual(args),
  });
}

export async function photoUrls(storeId, sku) {
  const sb = serviceClient();
  const { data } = await sb
    .from("photos")
    .select("path, source, sort_order, is_primary")
    .eq("store_id", storeId)
    .eq("sku", sku);
  // Camera/receive first so buyers see the real unit, not a mismatched catalog shot.
  const keys = cameraFirstRows(data)
    .map((row) => row.path)
    .filter((path) => path && !String(path).includes("/official-"));
  if (!keys.length) {
    const mainSku = await bundleMainSku(storeId, sku);
    if (mainSku) return photoUrls(storeId, mainSku);
  }
  if (!keys.length) throw new Error(`SKU ${sku} has no photos. Add at least one before listing on eBay.`);
  return keys.slice(0, 12).map((path) => publicPhotoUrl(path));
}

function money(cents) {
  return (Number(cents) / 100).toFixed(2);
}

async function categoryTreeId() {
  const market = marketplaceId();
  const { api } = ebayHosts(process.env.EBAY_ENV);
  const token = await applicationToken();
  const treeRes = await fetch(
    `${api}/commerce/taxonomy/v1/get_default_category_tree_id?marketplace_id=${market}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const tree = await treeRes.json();
  return { api, token, treeId: tree?.categoryTreeId || "0" };
}

async function itemAspects(storeId, unit) {
  const prepared = await prepareUnitAspects({ storeId, unit, liveCheck: true });
  if (!prepared.ready) {
    const err = new Error(
      `eBay still needs: ${prepared.missingRequired.join("; ")}. Set them on the unit’s eBay details, then tap E again.`,
    );
    err.code = "ebay_aspects_missing";
    err.missing = prepared.missingRequired;
    err.refreshed = prepared.refreshed;
    throw err;
  }
  return { aspects: prepared.aspects, categoryId: prepared.floor.ebayCategoryId, floor: prepared.floor };
}

function packageSize(unit) {
  const specs = listingMeasures(unit);
  const measured = {
    ...unit,
    package_length_in: Number(unit?.package_length_in) || specInches(specs, "depth") || parseMeasure(specs.depth_in) || parseMeasure(specs.length_in) || unit?.package_length_in,
    package_width_in: Number(unit?.package_width_in) || specInches(specs, "width") || parseMeasure(specs.width_in) || unit?.package_width_in,
    package_height_in: Number(unit?.package_height_in) || specInches(specs, "height") || parseMeasure(specs.height_in) || unit?.package_height_in,
    package_weight_lb: Number(unit?.package_weight_lb) || parseMeasure(specs.weight_lb || specs.weight_lbs) || unit?.package_weight_lb,
  };
  const packed = shippablePackage(measured);
  if (!packed.ok) {
    const err = new Error(packed.reason || "Package is over the carrier limit.");
    err.code = "package_over_limit";
    throw err;
  }
  return {
    dimensions: {
      length: String(packed.length),
      width: String(packed.width),
      height: String(packed.height),
      unit: "INCH",
    },
    weight: {
      value: String(packed.weight),
      unit: "POUND",
    },
  };
}

function listingCopy(unit) {
  const bundled = unit.listing_specs?.bundle_role === 'parent';
  const name = bundled
    ? unit.title
    : [unit.brand, unit.model].filter((p) => String(p || "").trim()).join(" ").trim() || unit.title || `SKU ${unit.sku}`;
  const titleBits = bundled ? [name] : [name, unit.condition, unit.category].filter((p) => p && String(p).trim());
  let title = titleBits.join(" — ");
  title += ` | SKU ${unit.sku}`;
  if (title.length > 80) title = title.slice(0, 77) + "...";
  const description = composeChannelDescription({
    listingBody: unit.listing_body,
    brand: unit.brand,
    model: unit.model,
    title: unit.title,
    specs: parseListingSpecs(unit.listing_specs),
    condition: unit.condition,
    testStatus: unit.test_status,
    defectNotes: unit.defect_notes,
    sku: unit.sku,
  });
  return { title, description: ebayDescription(description, unit.sku) };
}

export async function listSku(storeId, sku, draft = null) {
  const selling = await resolveEbayAccount(storeId, { role: "selling" }).catch(async () =>
    resolveEbayAccount(storeId),
  );
  requireEbayListingEnabled(selling);
  setTrace({ storeId, sku, source: "ebay-list" });
  const hint = { _account: selling, accountId: selling.id, role: "selling" };
  const sb = serviceClient();
  const { data: unit, error } = await sb.from("units").select("*").eq("store_id", storeId).eq("sku", sku).maybeSingle();
  if (error) throw new Error(error.message);
  if (!unit) throw new Error(`No unit ${sku}`);
  const assignedCategory = await assertBundlePush(storeId, sku, 'ebay');
  assertEbayListable(unit);
  if (unit.state !== "available" && unit.state !== "reserved") {
    throw new Error(`SKU ${sku} is ${unit.state}, not for sale.`);
  }
  if (unit.ask_cents == null || unit.ask_cents <= 0) {
    throw new Error(`SKU ${sku} needs a price before it can go on eBay.`);
  }
  const requestedQty = draft?.quantity == null ? Number(unit.qty_on_hand ?? 1) : Number(draft.quantity);
  const listQty = Math.trunc(requestedQty);
  if (!Number.isInteger(listQty) || listQty < 1) throw new Error(`SKU ${sku} has no available quantity to list.`);
  const { error: policyError } = await sb.rpc("assert_channel_eligible", {
    p_store: storeId,
    p_sku: sku,
    p_channel: "ebay",
  });
  if (policyError) throw new Error(policyError.message);
  const ownImages = draft?.imageUrls?.length ? draft.imageUrls : await photoUrls(storeId, sku);
  const loc = await ensureLocation(storeId, { forPickup: Boolean(draft?.pickupOnly) });
  // ensureLocation / ebayFetch use default resolve — pin selling account for all subsequent calls
  const fetchHint = hint;
  const copy = draft?.title
    ? { title: draft.title, description: appendClearanceFooter(draft.description || "") }
    : listingCopy(unit);
  let aspects;
  let cat;
  let condition;
  const draftHasCategory = Boolean(draft?.categoryId && (draft?.aspects || draft?.conditionPayload));
  if (draft && draftHasCategory) {
    aspects = draft.aspects || {};
    cat = String(draft.categoryId || "");
    condition = {
      payload: draft.conditionPayload,
      mapped: draft.conditionPayload,
      allowed: [],
    };
  } else {
    const prepared = await itemAspects(storeId, unit);
    aspects = { ...(prepared.aspects || {}), ...(draft?.aspects || {}) };
    cat = String(draft?.categoryId || prepared.categoryId || "");
    condition = draft?.conditionPayload
      ? { payload: draft.conditionPayload, mapped: draft.conditionPayload, allowed: [] }
      : await prepareUnitCondition({ unit, liveCheck: true });
  }
  if (cat !== assignedCategory?.category_id) {
    throw new Error(`eBay draft category ${cat || '(none)'} does not match confirmed Floor category ${assignedCategory?.category_id || '(none)'}. Refresh the draft.`);
  }
  aspects = { ...aspects, ...Object.fromEntries(Object.entries(assignedCategory.attributes || {})
    .map(([name, value]) => [name, [String(value)]])) };
  // Saved Floor attributes can still carry title-length Model values. eBay
  // rejects Model over 65 characters (errorId 25002), so always recompute it.
  aspects = { ...aspects, Model: [ebayModelValue(unit, parseListingSpecs(unit.listing_specs) || {})] };
  const pkg = draft?.package || (draft?.pickupOnly ? undefined : packageSize(unit));
  const policies = draft?.policies || (await ensurePolicies(storeId, fetchHint));
  const priceCents = draft?.priceCents ?? unit.ask_cents;
  if (String(selling.username || "").toLowerCase() === "pgg124-5") {
    throw new Error("Refusing to list on the personal eBay account.");
  }
  let storeCategoryNamesForOffer;
  try {
    const token = await userTokenForAccount(selling);
    const resolved = await ensureListingStoreCategories(token, {
      title: copy.title,
      category: unit.category,
      priceCents,
    }, selling);
    storeCategoryNamesForOffer = resolved.names;
  } catch (err) {
    if (err?.code === "ebay_write_refused") throw err;
    await floorLog({
      level: "warn",
      storeId,
      sku,
      event: "ebay.store_category_skip",
      message: err instanceof Error ? err.message : String(err),
    });
  }
  const identifiers = ebayIdentifiers(unit, aspects);
  if (!identifiers.validBrand) throw new Error("Brand needed before pushing to eBay.");
  if (identifiers.upcIssue) throw new Error(`UPC from the scan looks wrong (${identifiers.upcIssue}); check the barcode or leave blank.`);
  const upc = identifiers.upc || (draft?.upcRequired ? "Does not apply" : null);
  aspects = { ...aspects, Brand: [identifiers.brand], MPN: [identifiers.mpn], ...(upc && draft?.upcRequired ? { UPC: [upc] } : {}) };
  let images = ownImages;
  let epid = null;
  let catalogPhoto = { apply: false, reason: "not_checked" };
  try {
    catalogPhoto = await strictCatalogPhoto(storeId, unit, aspects, ownImages, fetchHint);
    if (catalogPhoto.apply) {
      images = catalogPhoto.imageUrls;
      epid = catalogPhoto.epid || null;
    }
  } catch (err) {
    catalogPhoto = { apply: false, reason: err instanceof Error ? err.message : String(err) };
  }

  await floorLog({
    storeId,
    sku,
    event: "list.plan",
    message: `list ${sku}`,
    detail: {
      floorGrade: unit.condition,
      category: unit.category,
      categoryId: cat,
      mapped: condition.mapped,
      payload: condition.payload,
      allowed: condition.allowed,
      epid,
      catalogPhoto,
      location: loc,
      policies,
      aspectKeys: Object.keys(aspects || {}),
      askCents: unit.ask_cents,
    },
  });

  const pickupOnly = Boolean(draft?.pickupOnly);
  const live = await resetUnpublishedOffers(storeId, sku);
  const { data: floorListing } = await sb
    .from("listings")
    .select("listing_id,offer_id,status")
    .eq("store_id", storeId)
    .eq("sku", sku)
    .eq("channel", "ebay")
    .maybeSingle();
  // Prefer Inventory offer when present; otherwise honor an already-live Trading listing_id.
  const publishedListingId =
    live?.listing?.listingId || live?.listingId ||
    (floorListing?.status === "listed" && floorListing?.listing_id && !floorListing?.offer_id
      ? floorListing.listing_id
      : null);

  // Already live via Trading (no Inventory offer) — leave it; phone edits work.
  if (publishedListingId && !live?.offerId) {
    return {
      sku,
      offerId: null,
      listingId: publishedListingId,
      viewUrl: ebayItemViewUrl(publishedListingId),
      accountId: selling.id,
      username: selling.username,
      via: "trading-existing",
    };
  }

  // Already live via Inventory API — revise that offer (desktop Seller Hub can edit these;
  // phone still cannot). New publishes use Trading so the eBay app can edit them.
  if (publishedListingId && live?.offerId) {
    const shipQty = {
      shipToLocationAvailability: {
        quantity: listQty,
        availabilityDistributions: [{ merchantLocationKey: loc, quantity: listQty }],
      },
    };
    const availability = pickupOnly
      ? {
          ...shipQty,
          pickupAtLocationAvailability: [
            {
              availabilityType: "IN_STOCK",
              fulfillmentTime: { value: 1, unit: "HOUR" },
              merchantLocationKey: loc,
              quantity: listQty,
            },
          ],
        }
      : shipQty;
    await ebayFetch(storeId, "PUT", `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`, {
      availability,
      ...condition.payload,
      conditionDescription: draft?.conditionNotes || unit.defect_notes || undefined,
      packageWeightAndSize: pkg,
      product: {
        title: copy.title,
        description: copy.description,
        imageUrls: images,
        brand: identifiers.brand,
        mpn: identifiers.mpn,
        ...(upc ? { upc: [upc] } : {}),
        aspects,
        ...(epid ? { epid } : {}),
      },
    }, fetchHint);
    const offerBody = {
      sku,
      marketplaceId: marketplaceId(),
      format: "FIXED_PRICE",
      availableQuantity: listQty,
      categoryId: cat,
      listingDescription: copy.description,
      listingPolicies: {
        fulfillmentPolicyId: policies.fulfillment,
        paymentPolicyId: policies.payment,
        returnPolicyId: policies.returnP,
        bestOfferTerms: {
          bestOfferEnabled:
            draft && Object.prototype.hasOwnProperty.call(draft, "bestOfferEnabled")
              ? Boolean(draft.bestOfferEnabled)
              : !!1, // pragma: allowlist secret
        },
      },
      merchantLocationKey: loc,
      listingDuration: "GTC",
      pricingSummary: { price: { value: money(priceCents), currency: "USD" } },
      ...(storeCategoryNamesForOffer?.length ? { storeCategoryNames: storeCategoryNamesForOffer } : {}),
    };
    await ebayFetch(storeId, "PUT", `/sell/inventory/v1/offer/${live.offerId}`, offerBody, fetchHint);
    await sb.from("listings").upsert(
      {
        store_id: storeId,
        sku,
        channel: "ebay",
        status: "listed",
        listing_id: publishedListingId,
        offer_id: live.offerId,
        ebay_account_id: selling.id || null,
        listed_at: new Date().toISOString(),
        delisted_at: null,
      },
      { onConflict: "store_id,sku,channel" },
    );
    return {
      sku,
      offerId: live.offerId,
      listingId: publishedListingId,
      viewUrl: ebayItemViewUrl(publishedListingId),
      accountId: selling.id,
      username: selling.username,
      via: "inventory",
    };
  }

  // New listing (or Trading-era SKU without an Inventory offer): Trading AddFixedPriceItem
  // so Seller Hub *and* the eBay phone app can edit the listing.
  const token = await userTokenForAccount(selling);
  const conditionEnum =
    condition?.payload?.condition ||
    condition?.mapped?.condition ||
    (typeof condition?.mapped === "string" ? condition.mapped : "") ||
    "";
  const conditionId =
    condition?.payload?.conditionId ||
    condition?.mapped?.conditionId ||
    tradingConditionId(conditionEnum);
  const conditionDescriptors =
    condition?.payload?.conditionDescriptors ||
    condition?.mapped?.conditionDescriptors ||
    draft?.conditionPayload?.conditionDescriptors ||
    undefined;
  const weightLb = Number(pkg?.weight?.value) || Number(unit.package_weight_lb) || 2;
  const lengthIn = Number(pkg?.dimensions?.length) || Number(unit.package_length_in) || 12;
  const widthIn = Number(pkg?.dimensions?.width) || Number(unit.package_width_in) || 10;
  const heightIn = Number(pkg?.dimensions?.height) || Number(unit.package_height_in) || 3;
  const bestOfferEnabled =
    draft && Object.prototype.hasOwnProperty.call(draft, "bestOfferEnabled")
      ? Boolean(draft.bestOfferEnabled)
      : !!1; // pragma: allowlist secret
  const created = await addFixedPriceItem(
    token,
    {
      title: copy.title,
      description: copy.description,
      categoryId: cat,
      price: money(priceCents),
      conditionId: String(conditionId),
      conditionDescriptors,
      conditionDescription: draft?.conditionNotes || unit.defect_notes || undefined,
      sku,
      quantity: listQty,
      imageUrls: images,
      aspects,
      weightLb,
      lengthIn,
      widthIn,
      heightIn,
      city: process.env.EBAY_LOCATION_CITY || "Penryn",
      postalCode: process.env.EBAY_LOCATION_POSTAL || "95663",
      floorCategory: unit.category,
      paymentPolicyId: policies.payment,
      returnPolicyId: policies.returnP,
      fulfillmentPolicyId: policies.fulfillment,
      bestOfferEnabled,
    },
    selling,
  );
  const listingId = created.listingId;
  await sb.from("listings").upsert(
    {
      store_id: storeId,
      sku,
      channel: "ebay",
      status: "listed",
      listing_id: listingId,
      offer_id: null,
      ebay_account_id: selling.id || null,
      listed_at: new Date().toISOString(),
      delisted_at: null,
    },
    { onConflict: "store_id,sku,channel" },
  );
  await floorLog({
    storeId,
    sku,
    event: "list.trading_created",
    detail: { listingId, via: "trading", pickupOnly },
  });
  return {
    sku,
    offerId: null,
    listingId,
    viewUrl: ebayItemViewUrl(listingId),
    accountId: selling.id,
    username: selling.username,
    via: "trading",
  };
}

/** Change only the available quantity on an existing offer. Price, title, photos, and policies are copied back unchanged. */
export async function setEbayAvailableQuantity(storeId, sku, quantity, { offerId = null } = {}) {
  const qty = Math.max(0, Math.trunc(Number(quantity) || 0));
  if (qty < 1) return withdrawSku(storeId, sku);
  const inv = await ebayFetch(storeId, "GET", `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`);
  await ebayFetch(storeId, "PUT", `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`, ebayInventoryQuantityBody(inv, qty));
  let resolved = offerId;
  if (!resolved) {
    const found = await ebayFetch(storeId, "GET", `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`).catch(() => null);
    resolved = found?.offers?.[0]?.offerId || null;
  }
  if (!resolved) return { ok: false, error: "no_ebay_offer" };
  const offer = await ebayFetch(storeId, "GET", `/sell/inventory/v1/offer/${resolved}`);
  await ebayFetch(storeId, "PUT", `/sell/inventory/v1/offer/${resolved}`, ebayOfferQuantityBody(offer, qty));
  if (String(offer?.status || "").toUpperCase() !== "PUBLISHED") {
    await ebayFetch(storeId, "POST", `/sell/inventory/v1/offer/${resolved}/publish`);
  }
  return { ok: true, quantity: qty, offerId: resolved };
}

export async function withdrawSku(storeId, sku) {
  let selling = null;
  try {
    selling = await resolveEbayAccount(storeId, { role: "selling" });
  } catch {
    selling = null;
  }
  // Listing-capable selling account always wins over the legacy global orders-only flag.
  if (!selling || !accountAllowsListing(selling)) {
    if (ebayOrdersOnly() || !ebayListingAllowed(selling)) {
      return { sku, skipped: true, reason: "orders_only" };
    }
  }
  requireEbayListingEnabled(selling);
  const sb = serviceClient();
  const { data: row } = await sb
    .from("listings")
    .select("*")
    .eq("store_id", storeId)
    .eq("sku", sku)
    .eq("channel", "ebay")
    .maybeSingle();

  let account = selling;
  if (row?.ebay_account_id) {
    try {
      account = await loadEbayAccount(storeId, { id: row.ebay_account_id });
    } catch {
      account = selling;
    }
  }
  const hint = { _account: account, accountId: account?.id };

  let offerId = row?.offer_id;
  if (!offerId) {
    try {
      const offers = await ebayFetch(storeId, "GET", `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`, undefined, hint);
      offerId = offers?.offers?.[0]?.offerId;
    } catch {
      offerId = null;
    }
  }
  if (offerId) {
    try {
      await ebayFetch(storeId, "POST", `/sell/inventory/v1/offer/${offerId}/withdraw`, {
        listingId: row?.listing_id || undefined,
      }, hint);
    } catch (err) {
      if (!/already|not published|unpublished/i.test(err.message)) {
        // Trading EndItem fallback for listings created outside Inventory API (migration / Vendoo).
        if (row?.listing_id && account) {
          const token = await userTokenForAccount(account);
          await endTradingItem(token, row.listing_id, "NotAvailable", account);
        } else {
          throw err;
        }
      }
    }
  } else if (row?.listing_id && account) {
    const token = await userTokenForAccount(account);
    try {
      await endTradingItem(token, row.listing_id, "NotAvailable", account);
    } catch (err) {
      if (!/already|ended|not found|invalid item/i.test(err.message)) throw err;
    }
  }
  await sb.from("listings").upsert(
    {
      store_id: storeId,
      sku,
      channel: "ebay",
      status: "delisted",
      listing_id: row?.listing_id ?? null,
      offer_id: offerId ?? row?.offer_id ?? null,
      ebay_account_id: row?.ebay_account_id ?? account?.id ?? null,
      delisted_at: new Date().toISOString(),
    },
    { onConflict: "store_id,sku,channel" },
  );
  await sb
    .from("delist_tasks")
    .update({ completed_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .eq("sku", sku)
    .eq("channel", "ebay")
    .is("completed_at", null);
  return { sku, offerId, accountId: account?.id || null };
}

/** Clear Floor's E when eBay already ended the offer (Seller Hub / API withdraw). */
export async function reconcileListedOffers(storeId) {
  const sb = serviceClient();
  const { data, error } = await sb
    .from("listings")
    .select("sku, offer_id, listing_id")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .eq("status", "listed");
  if (error) throw new Error(error.message);
  const results = [];
  for (const row of data ?? []) {
    let offers = [];
    try {
      offers = await listOffersForSku(storeId, row.sku);
    } catch (err) {
      results.push({ sku: row.sku, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    const live = offers.find(
      (o) =>
        String(o.status || "").toUpperCase() === "PUBLISHED" && (o.listing?.listingId || o.listingId),
    );
    if (live) {
      results.push({ sku: row.sku, listed: true });
      continue;
    }
    // Trading listings have no Inventory offer. A missing offer is not an ended listing.
    if (row.listing_id) {
      try {
        const account = await resolveEbayAccount(storeId, { role: "selling" });
        const token = await userTokenForAccount(account);
        const item = await getTradingItem(token, row.listing_id);
        if (String(item?.listingStatus || "").toLowerCase() === "active") {
          results.push({ sku: row.sku, listed: true, via: "trading" });
          continue;
        }
      } catch (err) {
        results.push({ sku: row.sku, error: err instanceof Error ? err.message : String(err) });
        continue;
      }
    } else {
      results.push({ sku: row.sku, skipped: "no_offer_or_listing" });
      continue;
    }
    await sb.from("listings").upsert(
      {
        store_id: storeId,
        sku: row.sku,
        channel: "ebay",
        status: "delisted",
        listing_id: row.listing_id ?? null,
        offer_id: row.offer_id ?? null,
        delisted_at: new Date().toISOString(),
      },
      { onConflict: "store_id,sku,channel" },
    );
    results.push({ sku: row.sku, cleared: true });
  }
  return results;
}

async function emailEndFailure(sb, storeId, sku, message) {
  void sb;
  void storeId;
  void sku;
  void message;
}

export async function withdrawOpenEbayTasks() {
  if (ebayDisabled()) return [];
  // Skip only when no selling account exists AND legacy orders-only is on.
  const sb = serviceClient();
  const { data: sellingAny } = await sb
    .from("ebay_accounts")
    .select("id")
    .eq("role", "selling")
    .eq("status", "connected")
    .limit(1)
    .maybeSingle();
  if (!sellingAny && ebayOrdersOnly()) return [];
  const { data, error } = await sb
    .from("delist_tasks")
    .select("id, store_id, sku, attempts, alerted_at")
    .eq("channel", "ebay")
    .is("completed_at", null);
  if (error) throw new Error(error.message);
  const results = [];
  for (const row of data ?? []) {
    try {
      await withdrawSku(row.store_id, row.sku);
      results.push({ sku: row.sku, ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = Number(row.attempts || 0) + 1;
      let alertedAt = row.alerted_at;
      if (!alertedAt) {
        await emailEndFailure(sb, row.store_id, row.sku, message);
        alertedAt = new Date().toISOString();
      }
      await sb.from("delist_tasks").update({ attempts, last_error: message, alerted_at: alertedAt }).eq("id", row.id);
      results.push({ sku: row.sku, error: message, attempts });
    }
  }
  return results;
}

function orderSku(order) {
  const items = order?.lineItems || [];
  for (const item of items) {
    if (item.sku) return String(item.sku);
  }
  return null;
}

function withListingSku(order, skuByItemId) {
  if (!order || orderSku(order) || !skuByItemId?.size) return order;
  const lineItems = (order.lineItems || []).map((item) => {
    if (item?.sku) return item;
    const id = String(item?.legacyItemId || item?.itemId || "");
    const sku = id && skuByItemId.get(id);
    return sku ? { ...item, sku } : item;
  });
  return { ...order, lineItems };
}

function orderCents(order) {
  return ebayOrderAmounts(order).itemCents;
}

/**
 * Seller-initiated cancel when the unit already sold in-store (in-store wins).
 * Uses Post-Order cancellation; failures are logged and do not block ingest.
 */
export async function cancelEbayOrderForSoldElsewhere(storeId, orderId, reason = "OUT_OF_STOCK_OR_CANNOT_FULFILL") {
  if (!orderId) return { ok: false, reason: "missing_order_id" };
  try {
    const selling = await resolveEbayAccount(storeId, { role: "selling" }).catch(() =>
      resolveEbayAccount(storeId),
    );
    const hosts = ebayHosts(process.env.EBAY_ENV);
    const token = await userTokenForAccount(selling);
    const res = await fetch(`${hosts.api}/post-order/v2/cancellation`, {
      method: "POST",
      headers: {
        Authorization: `TOKEN ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-EBAY-C-MARKETPLACE-ID": marketplaceIdFromEnv(),
      },
      body: JSON.stringify({
        legacyOrderId: String(orderId),
        cancelReason: reason,
      }),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      console.log(
        "ebay_cancel_sold_elsewhere",
        JSON.stringify({ orderId, status: res.status, body: json }),
      );
      return { ok: false, status: res.status, body: json };
    }
    return { ok: true, cancelId: json?.cancelId || json?.cancellationId || null, body: json };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log("ebay_cancel_sold_elsewhere", JSON.stringify({ orderId, error: message }));
    return { ok: false, error: message };
  }
}

async function repairEbayBuyerFields(sb, storeId, order) {
  const orderId = String(order?.orderId || "");
  if (!orderId) return;
  const username = String(order?.buyer?.username || "").trim();
  const { data: rows, error } = await sb
    .from("web_orders")
    .select("id, order_no, buyer_name, buyer_email, buyer_phone, ship_line1, ship_line2, ship_city, ship_region, ship_postal, marketplace_title")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .eq("order_no", orderId);
  if (error) throw new Error(error.message);
  for (const row of rows || []) {
    const patch = ebayBuyerFillPatch(row, order);
    if (!Object.keys(patch).length) continue;
    patch.updated_at = new Date().toISOString();
    const { error: upErr } = await sb.from("web_orders").update(patch).eq("id", row.id);
    if (upErr) throw new Error(upErr.message);
  }
  if (!username) return;
  const channelPatch = { buyer_username: username };
  const userId = String(order?.buyer?.userId || "").trim();
  if (userId) channelPatch.buyer_user_id = userId;
  const { error: userErr } = await sb
    .from("channel_orders")
    .update(channelPatch)
    .eq("store_id", storeId)
    .eq("provider", "ebay")
    .eq("order_id", orderId)
    .is("buyer_username", null);
  if (userErr) throw new Error(userErr.message);
}

async function ingestMultiEbayOrder(storeId, order, seller = {}) {
  const orderId = String(order.orderId);
  const sb = serviceClient();
  if (order.orderPaymentStatus && !ebayOrderState(order).paid) {
    return { skipped: true, orderId, reason: "not_a_paid_live_order" };
  }
  const { data: settingRows } = await sb.from("store_settings").select("key,value").eq("store_id", storeId)
    .in("key", ["ebay_fee_pct", "ebay_per_order_cents", "pickup_hold_hours"]);
  const setting = Object.fromEntries((settingRows || []).map((row) => [row.key, row.value]));
  const skus = [];
  for (const line of order.lineItems || []) {
    if (!line?.sku) continue;
    const resolved = await resolveFloorSku(sb, String(line.sku));
    line.sku = resolved;
    skus.push(resolved);
  }
  const { data: units } = skus.length
    ? await sb.from("units").select("sku,state,package_weight_lb").eq("store_id", storeId).in("sku", skus)
    : { data: [] };
  const weights = Object.fromEntries((units || []).map((unit) => [unit.sku, Number(unit.package_weight_lb) || 0]));
  const planned = planEbayOrderLines(order, {
    feePct: Number(setting.ebay_fee_pct ?? 13.25),
    perOrderCents: Number(setting.ebay_per_order_cents ?? 40),
    weights,
  });
  const { data: existing, error: existingError } = await sb.from("web_orders")
    .select("id, sku, payment_id, shipping_cents, item_cents, sale_id, status")
    .eq("store_id", storeId).eq("channel", "ebay").eq("order_no", orderId);
  if (existingError) throw new Error(existingError.message);
  const repair = ebayLineRepair(planned.plans, existing || []);
  if ((existing || []).length) await repairEbayBuyerFields(sb, storeId, order);
  const ship = ebayShipTo(order);
  const isPickup = ebayOrderIsLocalPickup(order);
  const unitBySku = new Map((units || []).map((unit) => [unit.sku, unit]));
  const created = [];
  for (const plan of repair.inserts) {
    const sku = plan.sku || "UNMATCHED";
    if (isDropshipSku(sku)) {
      const { syncDropshipSale } = await import("./dropship/autopilot.mjs");
      const { error: channelError } = await sb.from("channel_orders").insert({
        store_id: storeId,
        provider: "ebay",
        order_id: orderId,
        line_item_id: plan.lineItemId,
        sku,
        sale_id: null,
        item_cents: plan.itemCents,
        fee_cents: plan.feeCents,
        baked_ship_cents: 0,
        buyer_user_id: order?.buyer?.userId || null,
        buyer_username: order?.buyer?.username || null,
        buyer_eias_token: order?.buyer?.eiasToken || null,
      });
      if (channelError && !/duplicate key|23505/i.test(channelError.message)) throw new Error(channelError.message);
      const drop = await syncDropshipSale(storeId, {
        sku,
        channel: "ebay",
        channel_order_id: orderId,
        order_id: orderId,
        buyer_name: ship.name || order?.buyer?.username || null,
        ship_address: {
          name: ship.name || order?.buyer?.username || "Buyer",
          phone: ship.phone || null,
          line1: ship.line1 || null,
          line2: ship.line2 || null,
          city: ship.city || null,
          region: ship.region || null,
          postal: ship.postal || null,
          country: ship.country || "US",
        },
      });
      created.push({ sku, matchStatus: "dropship", saleId: null, lineItemId: plan.lineItemId, dropship: drop });
      continue;
    }
    const unit = plan.sku ? unitBySku.get(plan.sku) : null;
    let sale = null;
    let matchStatus = plan.sku ? "unmatched" : "unmatched";
    if (unit && (unit.state === "available" || unit.state === "reserved") && !isDropshipSku(sku)) {
      const { data, error } = await sb.rpc("finalize_sale_qty", {
        p_sku: sku,
        p_channel: "ebay",
        p_price_cents: plan.itemCents,
        p_qty: plan.qty,
        p_payment_method: "ebay",
        p_payment_id: plan.paymentId,
        p_note: isPickup ? "eBay LOCAL PICKUP" : "eBay order",
        p_tax_cents: 0,
        p_approval_id: null,
      });
      if (error) {
        if (/unit_not_sellable|duplicate key|23505/i.test(error.message)) matchStatus = "already_sold";
        else throw new Error(error.message);
      } else {
        sale = data;
        matchStatus = "matched";
      }
    } else if (unit) {
      matchStatus = "already_sold";
    }
    const webStatus = matchStatus === "already_sold" ? "canceled" : "paid";
    const { error: channelError } = await sb.from("channel_orders").insert({
      store_id: storeId,
      provider: "ebay",
      order_id: orderId,
      line_item_id: plan.lineItemId,
      sku,
      sale_id: sale?.id ?? null,
      item_cents: plan.itemCents,
      fee_cents: plan.feeCents,
      baked_ship_cents: 0,
      buyer_user_id: order?.buyer?.userId || null,
      buyer_username: order?.buyer?.username || null,
      buyer_eias_token: order?.buyer?.eiasToken || null,
    });
    if (channelError && !/duplicate key|23505/i.test(channelError.message)) throw new Error(channelError.message);
    const { error: orderError } = await sb.from("web_orders").insert({
      store_id: storeId,
      sku,
      sale_id: sale?.id ?? null,
      status: webStatus,
      channel: "ebay",
      fulfillment: isPickup ? "pickup" : "ship",
      order_no: orderId,
      paid_at: new Date().toISOString(),
      buyer_name: ship.name || order?.buyer?.username || null,
      buyer_email: ship.email || null,
      buyer_phone: ship.phone || null,
      ship_line1: isPickup ? null : ship.line1 || null,
      ship_line2: isPickup ? null : ship.line2 || null,
      ship_city: isPickup ? null : ship.city || null,
      ship_region: isPickup ? null : ship.region || null,
      ship_postal: isPickup ? null : ship.postal || null,
      item_cents: plan.itemCents,
      shipping_cents: isPickup ? 0 : plan.shipCents,
      tax_cents: 0,
      total_cents: plan.itemCents + (isPickup ? 0 : plan.shipCents),
      payment_id: plan.paymentId,
      payment_env: process.env.EBAY_ENV === "production" ? "production" : "sandbox",
      ebay_seller_username: seller.username || null,
      match_status: matchStatus,
      marketplace_fee_cents: plan.feeCents,
      marketplace_title: String(plan.title || `eBay order ${orderId}`).slice(0, 250),
      line_qty: Math.max(1, Math.trunc(Number(plan.qty) || 1)),
      ...(webStatus === "canceled" ? {
        canceled_at: new Date().toISOString(),
        cancel_source: "sold_in_store",
        cancel_reason: "This line was already sold. The other lines on the eBay order were left alone.",
      } : {}),
    });
    if (orderError) throw new Error(orderError.message);
    created.push({ sku, matchStatus, saleId: sale?.id ?? null, lineItemId: plan.lineItemId });
    if (plan.sku) {
      await sb.from("events").insert({
        store_id: storeId, sku: plan.sku, kind: "ebay_line_repair", actor: "eBay sync",
        note: `Recorded line ${plan.lineItemId} on eBay order ${orderId}`,
      }).then(() => undefined, () => undefined);
    }
  }
  for (const change of repair.shipping) {
    if (!change.id) continue;
    const row = (existing || []).find((item) => item.id === change.id);
    const itemCents = Number(row?.item_cents) || 0;
    await sb.from("web_orders").update({
      shipping_cents: change.shipping_cents,
      total_cents: itemCents + change.shipping_cents,
      updated_at: new Date().toISOString(),
    }).eq("id", change.id);
    if (row?.sale_id) {
      await sb.from("sales").update({ shipping_cents: change.shipping_cents }).eq("id", row.sale_id);
    }
    await sb.from("events").insert({
      store_id: storeId, sku: change.sku, kind: "ebay_line_repair", actor: "eBay sync",
      field: "shipping_cents", old_value: String(change.from_cents), new_value: String(change.shipping_cents),
      note: `Split eBay order ${orderId} shipping across its line items`,
    }).then(() => undefined, () => undefined);
  }
  return {
    orderId,
    multi: true,
    lines: planned.plans.map((plan) => plan.sku),
    created,
    shippingAdjusted: repair.shipping.map((change) => ({ sku: change.sku, from: change.from_cents, to: change.shipping_cents })),
    shipment: orderId,
  };
}

/** Record an unmatched lot order as sales of its items. A failure leaves the order unmatched. */
async function recordEbayLotSale(sb, storeId, orderId, sku) {
  if (!ebayLotSkus(sku).length) return null;
  const { data, error } = await sb.rpc("floor_record_ebay_lot_sale", { p_store: storeId, p_order: String(orderId) });
  if (error) {
    console.log("ebay_lot_sale", JSON.stringify({ orderId, sku, error: error.message }));
    return null;
  }
  if (!data?.recorded) return null;
  for (const part of data.sold_out || []) {
    await sb.from("ebay_drafts").delete().eq("store_id", storeId).eq("sku", part);
    // A failed end stays queued in delist_tasks for the next sync.
    await withdrawSku(storeId, part).catch((err) => {
      console.log("ebay_lot_withdraw", JSON.stringify({ orderId, sku: part, error: err instanceof Error ? err.message : String(err) }));
    });
  }
  return data;
}

export async function ingestEbayOrder(storeId, order, seller = {}) {
  const orderId = order?.orderId;
  if (!orderId) return { skipped: true, reason: "missing_order_id" };
  if ((order?.lineItems || []).length > 1) return ingestMultiEbayOrder(storeId, order, seller);
  const sb = serviceClient();
  const rawSku = orderSku(order) ? await resolveFloorSku(sb, orderSku(order)) : null;
  const sku = rawSku || "UNMATCHED";
  const seen = await sb
    .from("channel_orders")
    .select("order_id")
    .eq("store_id", storeId)
    .eq("provider", "ebay")
    .eq("order_id", orderId)
    .limit(1);
  if (seen.error) throw new Error(seen.error.message);
  if (seen.data?.length) {
    await repairEbayBuyerFields(sb, storeId, order);
    const lot = await recordEbayLotSale(sb, storeId, orderId, rawSku);
    if (lot) return { sku, orderId, saleId: lot.sale_id, matchStatus: "matched", lotSkus: lot.skus };
    return { skipped: true, sku, orderId };
  }

  // Dropship DS- SKUs never touch units / payouts / sold-but-listed.
  if (isDropshipSku(rawSku)) {
    const { syncDropshipSale } = await import("./dropship/autopilot.mjs");
    const ship = ebayShipTo(order);
    const amounts = ebayOrderAmounts(order);
    await sb.from("channel_orders").insert({
      store_id: storeId,
      provider: "ebay",
      order_id: orderId,
      sku: rawSku,
      sale_id: null,
      item_cents: amounts.itemCents || orderCents(order) || 0,
      fee_cents: 0,
      baked_ship_cents: 0,
      buyer_user_id: order?.buyer?.userId || null,
      buyer_username: order?.buyer?.username || null,
      buyer_eias_token: order?.buyer?.eiasToken || null,
    });
    const drop = await syncDropshipSale(storeId, {
      sku: rawSku,
      channel: "ebay",
      channel_order_id: orderId,
      order_id: orderId,
      buyer_name: ship.name || order?.buyer?.username || null,
      ship_address: {
        name: ship.name || order?.buyer?.username || "Buyer",
        phone: ship.phone || null,
        line1: ship.line1 || null,
        line2: ship.line2 || null,
        city: ship.city || null,
        region: ship.region || null,
        postal: ship.postal || null,
        country: ship.country || "US",
      },
    });
    return { sku: rawSku, orderId, dropship: true, ...drop };
  }
  const paidDup = await sb
    .from("web_orders")
    .select("id")
    .eq("store_id", storeId)
    .eq("payment_id", `ebay:${orderId}`)
    .maybeSingle();
  if (paidDup.data) return { skipped: true, sku, orderId, reason: "web_order_exists" };

  if (order.orderPaymentStatus && !ebayOrderState(order).paid) return { skipped: true, orderId, reason: "not_a_paid_live_order" };
  const previous = await sb.from("sales").select("id").eq("store_id", storeId).eq("channel", "ebay").eq("payment_id", `ebay:${orderId}`).limit(1);
  if (previous.error) throw new Error(previous.error.message);
  if (previous.data?.length) return { skipped: true, orderId, reason: "sale_history_exists" };
  const amounts = ebayOrderAmounts(order);
  const itemCents = amounts.itemCents || orderCents(order) || 0;
  const ship = ebayShipTo(order);
  const isPickup = ebayOrderIsLocalPickup(order);
  const title =
    order?.lineItems?.[0]?.title ||
    order?.lineItems?.[0]?.legacyItemId ||
    `eBay order ${orderId}`;

  let sale = null;
  let matchStatus = "unmatched";
  if (rawSku) {
    const { data: unit } = await sb
      .from("units")
      .select("sku,state,title")
      .eq("store_id", storeId)
      .eq("sku", rawSku)
      .maybeSingle();
    if (unit?.state === "available" || unit?.state === "reserved") {
      const { data, error } = await sb.rpc("finalize_sale_qty", {
        p_sku: rawSku,
        p_channel: "ebay",
        p_price_cents: itemCents,
        p_qty: orderLineQty("ebay", order),
        p_payment_method: "ebay",
        p_payment_id: `ebay:${orderId}`,
        p_note: isPickup ? "eBay LOCAL PICKUP" : "eBay order",
        p_tax_cents: 0,
        p_approval_id: null,
      });
      if (error) {
        if (/unit_not_sellable|duplicate key|23505/i.test(error.message)) {
          matchStatus = "already_sold";
        } else {
          throw new Error(error.message);
        }
      } else {
        sale = data;
        matchStatus = "matched";
      }
    } else if (unit) {
      matchStatus = "already_sold";
    }
  }

  let cancelResult = null;
  if (matchStatus === "already_sold") {
    // In-store sale wins: cancel the eBay order so the buyer is not left hanging.
    cancelResult = await cancelEbayOrderForSoldElsewhere(storeId, orderId);
  }

  const { data: settingRows } = await sb
    .from("store_settings")
    .select("key,value")
    .eq("store_id", storeId)
    .in("key", ["ebay_fee_pct", "ebay_per_order_cents", "pickup_hold_hours"]);
  const setting = Object.fromEntries((settingRows || []).map((row) => [row.key, row.value]));
  const feePct = Number(setting.ebay_fee_pct ?? 13.25);
  const perOrder = Number(setting.ebay_per_order_cents ?? 40);
  const feeCents = ebayFeeCents(itemCents, feePct, perOrder);
  const holdHours = Math.max(1, Number(setting.pickup_hold_hours ?? 48) || 48);
  let baked = 0;
  if (rawSku && !isPickup) {
    const { data: draft } = await sb
      .from("ebay_drafts")
      .select("shipping_mode,label_cents,shipping_buffer_cents")
      .eq("store_id", storeId)
      .eq("sku", rawSku)
      .maybeSingle();
    baked = draft?.shipping_mode === "free" ? Number(draft.label_cents || 0) + Number(draft.shipping_buffer_cents || 0) : 0;
  }

  await sb.from("channel_orders").insert({
    store_id: storeId,
    provider: "ebay",
    order_id: orderId,
    sku,
    sale_id: sale?.id ?? null,
    item_cents: itemCents,
    fee_cents: feeCents,
    baked_ship_cents: baked,
    buyer_user_id: order?.buyer?.userId || null,
    buyer_username: order?.buyer?.username || null,
    buyer_eias_token: order?.buyer?.eiasToken || null,
  });

  const paidAt = new Date();
  const webStatus = matchStatus === "already_sold" ? "canceled" : "paid";
  let pickupDeadline = null;
  if (isPickup && webStatus === "paid") {
    const { data: deadline } = await sb.rpc("pickup_deadline_from", {
      p_store: storeId,
      p_from: paidAt.toISOString(),
    });
    pickupDeadline = deadline || new Date(paidAt.getTime() + holdHours * 3600 * 1000).toISOString();
  }
  const { error: orderError } = await sb.from("web_orders").insert({
    store_id: storeId,
    sku,
    sale_id: sale?.id ?? null,
    status: webStatus,
    channel: "ebay",
    fulfillment: isPickup ? "pickup" : "ship",
    order_no: String(orderId),
    paid_at: paidAt.toISOString(),
    pickup_deadline: pickupDeadline,
    buyer_name: ship.name || order?.buyer?.username || null,
    buyer_email: ship.email || null,
    buyer_phone: ship.phone || null,
    ship_line1: isPickup ? null : ship.line1 || null,
    ship_line2: isPickup ? null : ship.line2 || null,
    ship_city: isPickup ? null : ship.city || null,
    ship_region: isPickup ? null : ship.region || null,
    ship_postal: isPickup ? null : ship.postal || null,
    item_cents: itemCents,
    shipping_cents: isPickup ? 0 : amounts.shipCents,
    tax_cents: 0,
    total_cents: itemCents + (isPickup ? 0 : amounts.shipCents),
    payment_id: `ebay:${orderId}`,
    payment_env: process.env.EBAY_ENV === "production" ? "production" : "sandbox",
    ebay_seller_username: seller.username || null,
    match_status: matchStatus,
    marketplace_fee_cents: feeCents,
    marketplace_title: String(title).slice(0, 250),
    line_qty: orderLineQty("ebay", order),
    ...(webStatus === "canceled"
      ? {
          canceled_at: paidAt.toISOString(),
          cancel_source: "sold_in_store",
          cancel_reason: cancelResult?.ok
            ? "Sold in store — eBay order cancelled"
            : `Sold in store — eBay cancel ${cancelResult?.ok === false ? "failed/pending" : "attempted"}`,
        }
      : {}),
  });
  if (orderError) console.log("ebay_packing_order", orderError.message);
  if (!orderError && matchStatus === "unmatched") {
    const lot = await recordEbayLotSale(sb, storeId, orderId, rawSku);
    if (lot) {
      return {
        sku, orderId, saleId: lot.sale_id, matchStatus: "matched", lotSkus: lot.skus,
        fulfillment: isPickup ? "pickup" : "ship",
      };
    }
  }

  if (isPickup && matchStatus === "matched" && rawSku) {
    const { data: alert } = await sb
      .from("alert_outbox")
      .select("id,payload")
      .eq("store_id", storeId)
      .eq("sku", rawSku)
      .eq("kind", "sale_delist")
      .is("sent_at", null)
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (alert?.id) {
      await sb
        .from("alert_outbox")
        .update({ payload: { ...(alert.payload || {}), channel: "ebay", local_pickup: true } })
        .eq("id", alert.id);
    }
  }

  let leavesStock = false;
  if (matchStatus === "matched" && rawSku) {
    const { data: after } = await sb.from("units").select("qty_on_hand,state").eq("store_id", storeId).eq("sku", rawSku).maybeSingle();
    leavesStock = saleLeavesStock(after);
  }

  if (matchStatus === "matched" && rawSku && !leavesStock) {
    await sb.from("ebay_drafts").delete().eq("store_id", storeId).eq("sku", rawSku);
    await sb.from("listings").upsert(
      {
        store_id: storeId,
        sku: rawSku,
        channel: "ebay",
        status: "delisted",
        delisted_at: new Date().toISOString(),
      },
      { onConflict: "store_id,sku,channel" },
    );
    // Orders-only accounts: do not end via API (quantity already gone on that seller).
    // Selling account: end on eBay when Floor records the sale (also covers sold-elsewhere delist path).
    try {
      const selling = await resolveEbayAccount(storeId, { role: "selling" });
      if (accountAllowsListing(selling)) {
        await withdrawSku(storeId, rawSku).catch(() => undefined);
      }
    } catch {
      if (!ebayOrdersOnly()) await withdrawSku(storeId, rawSku).catch(() => undefined);
    }
  }
  return {
    sku,
    orderId,
    saleId: sale?.id ?? null,
    matchStatus,
    fulfillment: isPickup ? "pickup" : "ship",
    canceledForSoldElsewhere: matchStatus === "already_sold",
    cancelResult,
  };
}

function fulfillmentOrdersPath() {
  const end = new Date();
  // Day-one lookback (override with EBAY_ORDERS_LOOKBACK_DAYS). Short windows miss early sales.
  const days = Math.max(1, Number(process.env.EBAY_ORDERS_LOOKBACK_DAYS) || 90);
  const start = new Date(end.getTime() - days * 24 * 3600 * 1000);
  const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, ".000Z");
  const filter = encodeURIComponent(`lastmodifieddate:[${iso(start)}..${iso(end)}]`);
  return `/sell/fulfillment/v1/order?limit=50&filter=${filter}`;
}

async function listedSoldBySku(storeId, { maxOfferChecks = 8 } = {}) {
  const sb = serviceClient();
  const { data, error } = await sb
    .from("listings")
    .select("sku, listing_id, offer_id")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .eq("status", "listed");
  if (error) throw new Error(error.message);
  const soldQty = {};
  const extras = [];
  let tradingChecks = 0;
  let offerChecks = 0;
  const rows = data ?? [];
  // Rotate which slice we ask eBay about. Walking every listed SKU 404s for minutes
  // and the 30s function was killed before either account's orders were saved.
  const start = rows.length ? (Math.floor(Date.now() / 600000) * maxOfferChecks) % rows.length : 0;
  const ordered = rows.slice(start).concat(rows.slice(0, start));
  for (const row of ordered) {
    if (offerChecks >= maxOfferChecks) break;
    offerChecks += 1;
    let offers = [];
    try {
      offers = await listOffersForSku(storeId, row.sku);
    } catch {
      offers = [];
    }
    const live =
      offers.find((o) => String(o.offerId) === String(row.offer_id)) ||
      offers.find((o) => String(o.status || "").toUpperCase() === "PUBLISHED") ||
      offers[0];
    let soldQuantity = Number(live?.listing?.soldQuantity || 0);
    let price = live?.pricingSummary?.price?.value || "0";
    let listingId = live?.listing?.listingId || live?.listingId || row.listing_id;
    // Inventory offer 404 (listing exists only as a Trading item id) used to
    // report soldQuantity 0, so a completed sale never entered Floor.
    if (!live && row.listing_id && tradingChecks < 25) {
      tradingChecks += 1;
      try {
        const item = await getTradingItem(await userToken(storeId), row.listing_id);
        soldQuantity = Number(item?.quantitySold || 0);
        if (item?.price) price = String(item.price);
        listingId = item?.itemId || row.listing_id;
      } catch {
        /* offer miss plus GetItem failure stays unsold this run */
      }
    }
    soldQty[row.sku] = soldQuantity;
    if (soldQuantity >= 1) {
      extras.push({
        sku: row.sku,
        listingId,
        price,
        soldQuantity,
      });
    }
  }
  return { soldQty, extras };
}

async function ingestFrom(storeId, order, source, bag) {
  order = withListingSku(order, bag.skuByItemId);
  const sku = orderSku(order);
  const orderId = order?.orderId;
  if (!orderId) return;
  if (bag.orders.has(orderId)) return;
  if (bag.skipFloor) {
    bag.results.push({ orderId, sku, source, skipped: true, reason: "personal_account" });
    bag.orders.add(orderId);
    return;
  }
  try {
    const row = await ingestEbayOrder(storeId, order, { username: bag.sellerUsername });
    bag.results.push({ ...row, source });
    bag.orders.add(orderId);
    if (row?.sku) bag.skus.add(row.sku);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/unit_not_sellable|duplicate key|23505/i.test(message)) {
      if (sku) bag.skus.add(sku);
      bag.results.push({ sku, orderId, source, skipped: true, reason: "already_sold" });
      return;
    }
    bag.results.push({ orderId, sku, source, error: message });
  }
}

/**
 * Mark Floor web_orders (+ sales) canceled when eBay reports CancelClosed* / FULLY_REFUNDED.
 * Unpaid / reversed cancels are stored as status=canceled (not refunded) so Admin groups them
 * under Cancelled rather than implying a kept seller payout that was then refunded.
 */
export async function reconcileCanceledEbayOrders(storeId, hint = {}, orders = null) {
  const sb = serviceClient();
  const rows = orders || await readEbayOrderPages(
    path => ebayFetch(storeId, "GET", path, undefined, hint), fulfillmentOrdersPath());
  const out = [];
  for (const order of rows) {
    if (!order?.orderId || !ebayOrderState(order).reversed) {
      const scope = order?.orderId ? refundScope(order) : { scope: "none", skus: [] };
      if (scope.scope === "lines") {
        for (const sku of scope.skus) {
          const { error } = await sb.rpc("floor_reconcile_ebay_line_refund", {
            p_store: storeId,
            p_order: String(order.orderId),
            p_sku: sku,
            p_evidence: order,
          });
          if (error) console.log("ebay_line_refund", JSON.stringify({ orderId: order.orderId, sku, error: error.message }));
          else out.push({ orderId: order.orderId, sku, partial: true });
        }
      } else if (scope.scope === "amount") {
        const refundCents = orderRefundAmountCents(order);
        if (refundCents > 0) {
          const { data, error } = await sb.rpc("floor_reconcile_ebay_amount_refund", {
            p_store: storeId,
            p_order: String(order.orderId),
            p_refund_cents: refundCents,
            p_evidence: order,
          });
          if (error) console.log("ebay_amount_refund", JSON.stringify({ orderId: order.orderId, error: error.message }));
          else out.push({ orderId: order.orderId, amount: true, refundCents, ...data });
        }
      }
      continue;
    }
    const { data, error } = await sb.rpc("floor_reconcile_ebay_reversal", {
      p_store: storeId, p_order: String(order.orderId), p_evidence: order,
    });
    if (error) throw new Error(error.message);
    out.push({ orderId: order.orderId, ...data });
  }
  return out;
}

async function listingSkuByItemId(storeId) {
  const sb = serviceClient();
  const { data: listed } = await sb
    .from("listings")
    .select("sku, listing_id")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .not("listing_id", "is", null);
  return new Map((listed || []).filter((row) => row.listing_id).map((row) => [String(row.listing_id), row.sku]));
}

/**
 * eBay has a shipping_fulfillment (label/tracking on their side): copy tracking + carrier onto
 * Floor web_orders but keep shipped_at null until staff marks shipped on Orders.
 */
export async function syncEbayShipments(storeId, orders, hint = {}) {
  const shipped = ordersWithShipment(orders);
  if (!shipped.length) return [];
  const sb = serviceClient();
  const { data: rows, error } = await sb
    .from("web_orders")
    .select("id,order_no,tracking_number,label_storage_path,marketplace_tracking_number")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .eq("status", "paid")
    .is("shipped_at", null)
    .in("order_no", shipped.map((o) => String(o.orderId)));
  if (error) throw new Error(error.message);
  const out = [];
  for (const row of rows ?? []) {
    const order = shipped.find((o) => String(o.orderId) === String(row.order_no));
    const path = fulfillmentPath(order);
    if (!path) continue;
    const fulfillment = await ebayFetch(storeId, "GET", path, undefined, hint);
    const patch = trackingPatch(fulfillment);
    if (!patch?.tracking_number) continue;
    const ebayNumber = compactTracking(patch.tracking_number);
    const next = {
      marketplace_tracking_number: ebayNumber,
      carrier: patch.carrier || null,
      updated_at: new Date().toISOString(),
    };
    const uploaded = compactTracking(row.tracking_number);
    if (row.label_storage_path && uploaded && uploaded !== ebayNumber) {
      next.label_tracking_mismatch = true;
      next.tracking_exception = `Uploaded label ${uploaded} does not match eBay ${ebayNumber}`;
    } else if (!row.label_storage_path) {
      next.tracking_number = ebayNumber;
      next.label_tracking_mismatch = false;
    }
    const { error: upErr } = await sb.from("web_orders").update(next).eq("id", row.id).is("shipped_at", null);
    if (upErr) throw new Error(upErr.message);
    await sb
      .from("web_order_emails")
      .update({ sent_at: new Date().toISOString(), last_error: "eBay order (no buyer email)" })
      .eq("order_id", row.id)
      .eq("kind", "tracking")
      .is("sent_at", null);
    out.push({ orderId: row.order_no, ...patch });
  }
  return out;
}

export async function pollEbayOrders(storeId, accountHint = {}) {
  const account = accountHint._account || (await resolveEbayAccount(storeId, accountHint));
  const hint = { _account: account, accountId: account.id };
  const feedsFloor = ebayAccountFeedsFloorOrders(account);
  const bag = {
    results: [],
    skus: new Set(),
    orders: new Set(),
    skuByItemId: new Map(),
    skipFloor: !feedsFloor,
    sellerUsername: account.username || null,
  };
  if (!feedsFloor) {
    bag.results.push({
      source: "account",
      accountId: account.id,
      username: account.username,
      skipped: true,
      reason: "personal_account",
    });
  }
  let fulfillmentOrders = null;
  try {
    bag.skuByItemId = await listingSkuByItemId(storeId);
  } catch {
    bag.skuByItemId = new Map();
  }
  try {
    fulfillmentOrders = await readEbayOrderPages(path => ebayFetch(storeId, "GET", path, undefined, hint), fulfillmentOrdersPath());
    for (const order of fulfillmentOrders) {
      // Do not ingest already-canceled / fully-refunded orders as new paid sales.
      const cancelState = String(order?.cancelStatus?.cancelState || "");
      const pay = String(order?.orderPaymentStatus || "");
      if (!ebayOrderState(order).paid) {
        bag.results.push({
          orderId: order?.orderId,
          source: "fulfillment",
          accountId: account.id,
          username: account.username,
          skipped: true,
          reason: "not_a_paid_live_order",
        });
        continue;
      }
      await ingestFrom(storeId, order, "fulfillment", bag);
    }
    // Same response: pull eBay tracking onto To-ship rows without changing Orders tab stage.
    try {
      const moved = await syncEbayShipments(storeId, fulfillmentOrders, hint);
      if (moved.length) bag.results.push({ source: "shipment_sync", accountId: account.id, shipped: moved });
    } catch (err) {
      bag.results.push({ source: "shipment_sync", accountId: account.id, error: err instanceof Error ? err.message : String(err) });
    }
  } catch (err) {
    bag.results.push({
      source: "fulfillment",
      accountId: account.id,
      username: account.username,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    const reconciled = await reconcileCanceledEbayOrders(storeId, hint, fulfillmentOrders);
    if (reconciled.length) bag.results.push({ source: "cancel_reconcile", accountId: account.id, reconciled });
  } catch (err) {
    bag.results.push({
      source: "cancel_reconcile",
      accountId: account.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const reversedIds = new Set((fulfillmentOrders || []).filter(o => ebayOrderState(o).reversed).map(o => String(o.orderId)));
  try {
    const trading = await getSellerOrders(await userTokenForAccount(account));
    for (const order of trading) {
      const withSku = attachListingSku(order, bag.skuByItemId);
      if (reversedIds.has(String(withSku.orderId)) || !tradingOrderIsSale(withSku)) continue;
      await ingestFrom(storeId, tradingOrderToIngest(withSku), "trading", bag);
    }
  } catch (err) {
    bag.results.push({
      source: "trading",
      accountId: account.id,
      username: account.username,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const sb = serviceClient();
  const syncErrors = bag.results.filter((r) => r?.error).map((r) => `${r.source}: ${r.error}`);
  if (account.id) {
    await sb
      .from("ebay_accounts")
      .update({
        updated_at: new Date().toISOString(),
        last_error: syncErrors.length ? syncErrors.join(" | ").slice(0, 500) : null,
      })
      .eq("id", account.id);
  }
  await sb
    .from("connections")
    .update({
      updated_at: new Date().toISOString(),
      last_error: syncErrors.length ? syncErrors.join(" | ").slice(0, 500) : null,
    })
    .eq("store_id", storeId)
    .eq("provider", "ebay");
  await sb.from("store_settings").upsert(
    { store_id: storeId, key: "ebay_last_sync_at", value: new Date().toISOString() },
    { onConflict: "store_id,key" },
  );
  return bag.results;
}

export async function pollAllStores() {
  if (ebayDisabled()) return [];
  const sb = serviceClient();
  const { data: accounts, error } = await sb
    .from("ebay_accounts")
    .select("id,store_id,username,role")
    .eq("status", "connected");
  if (error) throw new Error(error.message);

  const byStore = new Map();
  for (const row of accounts ?? []) {
    if (!byStore.has(row.store_id)) byStore.set(row.store_id, []);
    byStore.get(row.store_id).push(row);
  }

  // Legacy stores that still only have connections(ebay).
  if (!byStore.size) {
    const { data: legacy } = await sb.from("connections").select("store_id").eq("provider", "ebay").eq("status", "connected");
    for (const row of legacy ?? []) byStore.set(row.store_id, [{ id: null, store_id: row.store_id, role: "orders_only" }]);
  }

  const out = [];
  for (const [storeId, rows] of byStore) {
    const accountResults = [];
    for (const row of rows) {
      if (!ebayAccountFeedsFloorOrders(row)) {
        accountResults.push({
          accountId: row.id,
          username: row.username,
          role: row.role,
          skipped: true,
          reason: "personal_account_unlinked",
        });
        continue;
      }
      try {
        const hint = row.id ? { accountId: row.id } : {};
        accountResults.push({
          accountId: row.id,
          username: row.username,
          role: row.role,
          orders: await pollEbayOrders(storeId, hint),
        });
      } catch (err) {
        accountResults.push({
          accountId: row.id,
          username: row.username,
          role: row.role,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    out.push({ storeId, accounts: accountResults, orders: accountResults.flatMap((a) => a.orders || []) });
  }
  return out;
}

export async function disconnectEbay(storeId, accountId = null) {
  const sb = serviceClient();
  if (accountId) {
    await disconnectEbayAccount(storeId, accountId);
    return { ok: true, accounts: await listEbayAccounts(storeId) };
  }
  const accounts = await listEbayAccounts(storeId);
  for (const row of accounts) {
    if (row.status === "connected") await disconnectEbayAccount(storeId, row.id);
  }
  await sb.from("connections").upsert({
    store_id: storeId,
    provider: "ebay",
    status: "disconnected",
    token_ciphertext: null,
    refresh_ciphertext: null,
    scopes: null,
    account_label: null,
    expires_at: null,
    connected_at: null,
    last_error: null,
    updated_at: new Date().toISOString(),
  });
  await sb.from("channel_config").upsert(
    { store_id: storeId, channel: "ebay", mode: "off", updated_at: new Date().toISOString() },
    { onConflict: "store_id,channel" },
  );
  return { ok: true, accounts: await listEbayAccounts(storeId) };
}

export async function ebayConnectionStatus(storeId) {
  const sb = serviceClient();
  const accounts = await listEbayAccounts(storeId);
  const selling = accounts.find((a) => a.role === "selling" && a.status === "connected") || null;
  const ordersOnlyAccount =
    accounts.find((a) => a.role === "orders_only" && a.status === "connected") || null;
  const primary =
    selling ||
    ordersOnlyAccount ||
    accounts.find((a) => a.status === "connected") ||
    null;

  // Legacy fallback display when ebay_accounts not backfilled yet.
  let legacy = null;
  if (!accounts.length) {
    const { data: conn } = await sb
      .from("connections")
      .select("status,account_label,connected_at,updated_at,expires_at,last_error,scopes")
      .eq("store_id", storeId)
      .eq("provider", "ebay")
      .maybeSingle();
    legacy = conn;
  }

  const { data: sync } = await sb
    .from("store_settings")
    .select("value")
    .eq("store_id", storeId)
    .eq("key", "ebay_last_sync_at")
    .maybeSingle();
  let lastSync = null;
  try {
    lastSync = typeof sync?.value === "string" ? JSON.parse(sync.value) : sync?.value ?? null;
  } catch {
    lastSync = sync?.value ?? null;
  }

  const connected = Boolean(primary) || legacy?.status === "connected";
  return {
    connected,
    username: primary?.username || legacy?.account_label || null,
    connectedAt: primary?.connected_at || legacy?.connected_at || null,
    lastSyncAt: lastSync,
    expiresAt: primary?.expires_at || legacy?.expires_at || null,
    lastError: primary?.last_error || legacy?.last_error || null,
    scopes: primary?.scopes || legacy?.scopes || [],
    hasFinances:
      (Array.isArray(primary?.scopes) && primary.scopes.some((s) => String(s).includes("sell.finances"))) ||
      (Array.isArray(legacy?.scopes) && legacy.scopes.some((s) => String(s).includes("sell.finances"))),
    ordersOnly: !selling && (ebayOrdersOnly() || Boolean(ordersOnlyAccount)),
    listingEnabled: Boolean(selling),
    disabled: ebayDisabled(),
    requiredUsername: process.env.EBAY_REQUIRED_USERNAME || "pgg124-5",
    sellingAccount: selling,
    ordersOnlyAccount,
    accounts,
    migrationReady: Boolean(selling?.policiesReady && ordersOnlyAccount),
  };
}

export function notificationChallenge(challengeCode, endpoint, verificationToken) {
  return createHash("sha256").update(challengeCode + verificationToken + endpoint).digest("hex");
}

export async function subscribeNotifications(storeId) {
  let selling = null;
  try {
    selling = await resolveEbayAccount(storeId, { role: "selling" });
  } catch {
    selling = null;
  }
  if (!accountAllowsListing(selling) && ebayOrdersOnly()) return { skipped: true, reason: "orders_only" };
  const endpoint = requireEnv("EBAY_NOTIFICATION_ENDPOINT");
  const token = requireEnv("EBAY_NOTIFICATION_TOKEN");
  const dests = await ebayFetch(storeId, "GET", "/commerce/notification/v1/destination");
  let destinationId = dests?.destinations?.[0]?.destinationId;
  if (!destinationId) {
    const created = await ebayFetch(storeId, "POST", "/commerce/notification/v1/destination", {
      name: "Floor",
      status: "ENABLED",
      deliveryConfig: { endpoint, verificationToken: token },
    });
    destinationId = created.destinationId;
  }
  const subs = await ebayFetch(storeId, "GET", "/commerce/notification/v1/subscription");
  const have = new Set((subs?.subscriptions ?? []).map((s) => s.topicId));
  if (destinationId) {
    for (const topicId of ["MARKETPLACE_ACCOUNT_DELETION", "ORDER_CONFIRMATION"]) {
      if (have.has(topicId)) continue;
      try {
        await ebayFetch(storeId, "POST", "/commerce/notification/v1/subscription", {
          topicId,
          status: "ENABLED",
          destinationId,
        });
      } catch (err) {
        console.log("ebay_notify_subscribe", topicId, err instanceof Error ? err.message : String(err));
      }
    }
  }
  return { destinationId };
}
