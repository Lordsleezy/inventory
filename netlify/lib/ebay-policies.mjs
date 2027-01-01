/**
 * Business policies for the store selling account.
 * Required: Calculated Shipping – Buyer Pays (no free shipping, no local pickup),
 * no returns on the listing, and a payment policy.
 */
import { assertEbaySellerWrite, ebayFetchAccount, markAccountPolicies } from "./ebay-accounts.mjs";
import { marketplaceIdFromEnv } from "./ebay-env.mjs";
import { ensureNoAutoApproveReturns } from "./ebay-returns.mjs";

const POLICY_NAMES = {
  payment: "OBI Payments",
  returnP: "OBI No Returns",
  /** Previous names. Updated in place so listings already on this policy pick up the new terms. */
  returnPLegacy: "OBI Returns – 30 Day Buyer Pays",
  returnPLegacyAsIs: "OBI No Returns – As Is",
  fulfillment: "OBI Calculated Shipping – Buyer Pays",
  /** Separate from calculated shipping — used only for local-pickup listings. */
  localPickup: "OBI Local Pickup Only",
};

/** Listings do not offer returns. eBay Money Back Guarantee claims can still be opened. */
export function noReturnsPolicyBody(market) {
  return {
    name: POLICY_NAMES.returnP,
    marketplaceId: market,
    categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }],
    returnsAccepted: false,
    internationalOverride: { returnsAccepted: false },
  };
}

/** Older callers still write the no-returns policy. */
export function buyerPaysReturnPolicyBody(market) {
  return noReturnsPolicyBody(market);
}

function policyIdOf(row, kind) {
  return row?.[`${kind}PolicyId`] || row?.policyId || row?.id || null;
}

function hasSellingPolicyProgram(json) {
  const programs = json?.programs || [];
  return programs.some((p) => String(p.programType || p.program || p) === "SELLING_POLICY_MANAGEMENT");
}

async function optIn(account) {
  try {
    const current = await ebayFetchAccount(account, "GET", "/sell/account/v1/program/get_opted_in_programs");
    if (hasSellingPolicyProgram(current)) return;
  } catch (err) {
    console.log("ebay_list_programs", err instanceof Error ? err.message : String(err));
  }
  try {
    await ebayFetchAccount(account, "POST", "/sell/account/v1/program/opt_in", {
      programType: "SELLING_POLICY_MANAGEMENT",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/already opted|already enrolled|duplicate/i.test(message)) return;
    throw err;
  }
}

async function listPolicies(account, kind) {
  const market = marketplaceIdFromEnv();
  const json = await ebayFetchAccount(
    account,
    "GET",
    `/sell/account/v1/${kind}_policy?marketplace_id=${market}`,
  );
  return json?.[`${kind}Policies`] || json?.policies || [];
}

function findNamed(rows, kind, name) {
  return (rows || []).find((row) => String(row?.name || "").trim() === name) || null;
}

async function ensurePayment(account, market, existing) {
  const named = findNamed(existing, "payment", POLICY_NAMES.payment) || existing[0] || null;
  const id = policyIdOf(named, "payment");
  const body = {
    name: POLICY_NAMES.payment,
    marketplaceId: market,
    categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }],
    immediatePay: false,
  };
  if (id) {
    const updated = await ebayFetchAccount(account, "PUT", `/sell/account/v1/payment_policy/${id}`, body);
    return String(updated.paymentPolicyId || updated.id || id);
  }
  const created = await ebayFetchAccount(account, "POST", "/sell/account/v1/payment_policy", body);
  return String(created.paymentPolicyId || created.id);
}

async function ensureBuyerPaysReturns(account, market, existing) {
  const named =
    findNamed(existing, "return", POLICY_NAMES.returnP) ||
    findNamed(existing, "return", POLICY_NAMES.returnPLegacy) ||
    findNamed(existing, "return", POLICY_NAMES.returnPLegacyAsIs) ||
    (existing || []).find((row) => String(row?.returnPolicyId || row?.policyId || "") === String(account.return_policy_id || "")) ||
    null;
  const id = policyIdOf(named, "return");
  const body = noReturnsPolicyBody(market);
  if (id) {
    const updated = await ebayFetchAccount(account, "PUT", `/sell/account/v1/return_policy/${id}`, body);
    return String(updated.returnPolicyId || updated.id || id);
  }
  const created = await ebayFetchAccount(account, "POST", "/sell/account/v1/return_policy", body);
  return String(created.returnPolicyId || created.id);
}

function calculatedService(code, sortOrder) {
  return {
    sortOrder,
    shippingCarrierCode: "USPS",
    shippingServiceCode: code,
    freeShipping: false,
    buyerResponsibleForShipping: false,
    buyerResponsibleForPickup: false,
  };
}

/** Ground Advantage first, then Priority and Express. A later reconnect must not put Priority back first. */
export function calculatedBuyerPaysBody(market) {
  return {
    name: POLICY_NAMES.fulfillment,
    marketplaceId: market,
    categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }],
    localPickup: false,
    freightShipping: false,
    pickupDropOff: false,
    globalShipping: false,
    handlingTime: { value: 2, unit: "DAY" },
    shippingOptions: [
      {
        optionType: "DOMESTIC",
        costType: "CALCULATED",
        packageHandlingCost: { value: "0.0", currency: "USD" },
        shippingServices: [
          calculatedService("USPSParcel", 1),
          calculatedService("USPSPriority", 2),
          calculatedService("USPSExpressMail", 3),
        ],
      },
    ],
  };
}

async function ensureFulfillment(account, market, existing) {
  const named = findNamed(existing, "fulfillment", POLICY_NAMES.fulfillment) || null;
  const id = policyIdOf(named, "fulfillment");
  const body = calculatedBuyerPaysBody(market);
  if (id) {
    try {
      const updated = await ebayFetchAccount(account, "PUT", `/sell/account/v1/fulfillment_policy/${id}`, body);
      return String(updated.fulfillmentPolicyId || updated.id || id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/same as in the system|20403/i.test(message)) return String(id);
      throw err;
    }
  }
  const created = await ebayFetchAccount(account, "POST", "/sell/account/v1/fulfillment_policy", body);
  return String(created.fulfillmentPolicyId || created.id);
}

/**
 * Create or update the three required business policies on a selling account.
 * Persists IDs on ebay_accounts.
 */
export async function ensureBusinessPolicies(account) {
  if (!account || account.role !== "selling") {
    throw new Error("Business policies can only be created on the selling eBay account.");
  }
  const market = marketplaceIdFromEnv();
  await optIn(account);
  const [payments, returns, fulfillments] = await Promise.all([
    listPolicies(account, "payment"),
    listPolicies(account, "return"),
    listPolicies(account, "fulfillment"),
  ]);
  const payment = await ensurePayment(account, market, payments);
  const returnP = await ensureBuyerPaysReturns(account, market, returns);
  const fulfillment = await ensureFulfillment(account, market, fulfillments);
  if (!payment || !returnP || !fulfillment) {
    throw new Error("eBay did not return payment, return, and fulfillment policy IDs after create.");
  }
  // Keep RMA required so eBay does not EBAY_RULE_AUTO_APPROVE returns for the buyer.
  const returnPreference = await ensureNoAutoApproveReturns(account).catch((err) => ({
    ok: false,
    error: String(err?.message || err).slice(0, 200),
  }));
  const policies = { payment, returnP, fulfillment, names: POLICY_NAMES, returnPreference };
  if (account.id) await markAccountPolicies(account.id, policies);
  return policies;
}

function pickupOnlyFulfillmentBody(market, name = POLICY_NAMES.localPickup) {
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

function isLocalPickupOnlyPolicy(policy) {
  if (!policy?.localPickup) return false;
  const services = (policy.shippingOptions || []).flatMap((opt) => opt?.shippingServices || []);
  return services.length === 0 && !policy.freightShipping;
}

/**
 * Create (or reuse) a LOCAL PICKUP ONLY fulfillment policy on the selling account.
 * Does NOT modify or replace "OBI Calculated Shipping – Buyer Pays".
 * Does NOT overwrite ebay_accounts.fulfillment_policy_id.
 */
export async function ensureLocalPickupFulfillmentPolicy(account) {
  if (!account || account.role !== "selling") {
    throw new Error("Local pickup policy can only be created on the selling eBay account.");
  }
  const market = marketplaceIdFromEnv();
  await optIn(account);
  const fulfillments = await listPolicies(account, "fulfillment");
  const named = findNamed(fulfillments, "fulfillment", POLICY_NAMES.localPickup);
  const id = policyIdOf(named, "fulfillment");
  if (named && id && isLocalPickupOnlyPolicy(named)) {
    return {
      fulfillmentPolicyId: String(id),
      name: POLICY_NAMES.localPickup,
      reused: true,
      paymentPolicyId: account.payment_policy_id || null,
      returnPolicyId: account.return_policy_id || null,
    };
  }
  const body = pickupOnlyFulfillmentBody(market, POLICY_NAMES.localPickup);
  if (id) {
    const updated = await ebayFetchAccount(account, "PUT", `/sell/account/v1/fulfillment_policy/${id}`, body);
    return {
      fulfillmentPolicyId: String(updated.fulfillmentPolicyId || updated.id || id),
      name: POLICY_NAMES.localPickup,
      reused: false,
      paymentPolicyId: account.payment_policy_id || null,
      returnPolicyId: account.return_policy_id || null,
    };
  }
  const created = await ebayFetchAccount(account, "POST", "/sell/account/v1/fulfillment_policy", body);
  return {
    fulfillmentPolicyId: String(created.fulfillmentPolicyId || created.id),
    name: POLICY_NAMES.localPickup,
    reused: false,
    paymentPolicyId: account.payment_policy_id || null,
    returnPolicyId: account.return_policy_id || null,
  };
}

/**
 * Reuse existing payment + no-returns policies and attach the pickup fulfillment policy.
 * Never creates duplicate payment/return policies.
 */
export async function policiesForLocalPickup(account) {
  let payment = account.payment_policy_id || null;
  let returnP = account.return_policy_id || null;
  if (!payment || !returnP) {
    const ensured = await ensureBusinessPolicies(account);
    payment = ensured.payment;
    returnP = ensured.returnP;
  }
  const pickup = await ensureLocalPickupFulfillmentPolicy(account);
  return {
    payment,
    returnP,
    fulfillment: pickup.fulfillmentPolicyId,
    pickupPolicyName: pickup.name,
    pickupReused: pickup.reused,
  };
}

/** Update or create the no-returns policy. Does not touch payment or shipping policies. */
export async function applyBuyerPaysReturnPolicy(account) {
  if (!account) throw new Error("eBay account required");
  assertEbaySellerWrite(account);
  const market = marketplaceIdFromEnv();
  await optIn(account);
  const returns = await listPolicies(account, "return");
  const returnPolicyId = await ensureBuyerPaysReturns(account, market, returns);
  return { returnPolicyId, name: POLICY_NAMES.returnP, previousIds: (returns || []).map((row) => policyIdOf(row, "return")).filter(Boolean) };
}

export { POLICY_NAMES, ensureBuyerPaysReturns, isLocalPickupOnlyPolicy, pickupOnlyFulfillmentBody };
