/** Shipping labels tab. Packers quote and buy only the cheapest Pirate Ship label. */
import { createHash, randomBytes } from "node:crypto";
import { json, corsHeaders, serviceClient, staffFromEvent } from "../lib/server.mjs";
import { netlifyHandler } from "../lib/floor-log.mjs";
import { cheapestRate, packageReady, workerOnline } from "../lib/packing-labels.mjs";
import { storeOrderLabelFile } from "../lib/order-label.mjs";

function hashSecret(secret) {
  return createHash("sha256").update(String(secret)).digest("hex");
}

function workerSecret(event) {
  const header = event.headers.authorization || event.headers.Authorization || "";
  return header.replace(/^Bearer\s+/i, "").trim();
}

async function requireWorker(sb, event, storeId) {
  const secret = workerSecret(event);
  if (!secret || !storeId) throw new Error("worker_denied");
  const { data } = await sb.from("packing_label_workers").select("secret_hash").eq("store_id", storeId).maybeSingle();
  if (!data?.secret_hash || data.secret_hash !== hashSecret(secret)) throw new Error("worker_denied");
}

async function loadOrder(sb, storeId, orderId) {
  const { data, error } = await sb.from("web_orders").select("*").eq("store_id", storeId).eq("id", orderId).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

function orderReady(order) {
  if (!order || order.status !== "paid" || order.fulfillment !== "ship" || order.shipped_at) return "This order is not waiting to ship.";
  if (!order.ship_line1 || !order.ship_city || !order.ship_postal) return "This order has no ship-to address.";
  if (order.pack_condition === "not_as_listed") return "Condition was marked not as listed. Do not buy a label.";
  if (order.pack_condition !== "ok") return "Confirm the item matches the listing before buying a label.";
  if (order.label_cost_cents != null || order.tracking_number) return "This order already has a label.";
  return "";
}

async function handle(event) {
  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers: corsHeaders(), body: "" };
  if (event.httpMethod !== "POST") return json(405, { error: "post_only" });
  const body = JSON.parse(event.body || "{}");
  const sb = serviceClient();
  const action = String(body.action || "");

  if (action.startsWith("worker_")) {
    const storeId = String(body.store_id || "");
    try { await requireWorker(sb, event, storeId); }
    catch { return json(401, { error: "worker_denied" }); }

    if (action === "worker_heartbeat") {
      const status = ["online", "needs_login", "offline"].includes(body.status) ? body.status : "online";
      const { error } = await sb.from("packing_label_workers").update({
        last_seen_at: new Date().toISOString(),
        status,
        detail: String(body.detail || "").slice(0, 240) || null,
        updated_at: new Date().toISOString(),
      }).eq("store_id", storeId);
      if (error) return json(500, { error: error.message });
      return json(200, { ok: true });
    }

    if (action === "worker_claim") {
      const stale = new Date(Date.now() - 120000).toISOString();
      await sb.from("packing_label_jobs").update({ status: "queued", claimed_at: null, updated_at: new Date().toISOString() })
        .eq("store_id", storeId).eq("status", "quoting").lt("updated_at", stale);
      await sb.from("packing_label_jobs").update({ claimed_at: null, updated_at: new Date().toISOString() })
        .eq("store_id", storeId).eq("status", "buying").lt("claimed_at", stale);
      const { data: job } = await sb.from("packing_label_jobs")
        .select("*").eq("store_id", storeId).in("status", ["queued", "buying"])
        .is("claimed_at", null)
        .order("created_at").limit(1).maybeSingle();
      if (!job) return json(200, { job: null });
      const next = job.status === "buying" ? "buying" : "quoting";
      const now = new Date().toISOString();
      const { data: claimed, error } = await sb.from("packing_label_jobs")
        .update({ status: next, claimed_at: now, updated_at: now })
        .eq("id", job.id).eq("status", job.status).is("claimed_at", null).select("*").maybeSingle();
      if (error) return json(500, { error: error.message });
      if (!claimed) return json(200, { job: null });
      const order = await loadOrder(sb, storeId, claimed.order_id);
      return json(200, { job: claimed, order });
    }

    if (action === "worker_quoted") {
      const rate = cheapestRate([{ carrier: body.carrier, service: body.service, cents: body.cents }]);
      if (!rate) return json(400, { error: "no_rate" });
      const { error } = await sb.from("packing_label_jobs").update({
        status: "quoted",
        cheapest_carrier: rate.carrier,
        cheapest_service: rate.service,
        cheapest_cents: rate.cents,
        error: null,
        updated_at: new Date().toISOString(),
      }).eq("id", body.job_id).eq("store_id", storeId).eq("status", "quoting");
      if (error) return json(500, { error: error.message });
      return json(200, { ok: true });
    }

    if (action === "worker_bought") {
      const { data: job } = await sb.from("packing_label_jobs").select("*").eq("id", body.job_id).eq("store_id", storeId).maybeSingle();
      if (!job || job.status !== "buying") return json(409, { error: "job_not_buying" });
      const order = await loadOrder(sb, storeId, job.order_id);
      const blocked = orderReady(order);
      if (blocked) return json(409, { error: blocked });
      const cents = Math.round(Number(body.cents));
      const tracking = String(body.tracking || "").trim();
      const carrier = String(body.carrier || job.cheapest_carrier || "USPS").trim();
      if (!tracking || !Number.isInteger(cents) || cents <= 0) return json(400, { error: "label_incomplete" });
      if (job.cheapest_cents != null && cents !== job.cheapest_cents) return json(409, { error: "price_changed" });
      let labelPath = null;
      let labelName = null;
      if (body.label_base64) {
        const stored = await storeOrderLabelFile(sb, {
          storeId,
          orderId: order.id,
          bytes: Buffer.from(String(body.label_base64), "base64"),
          filename: "pirate-ship-label.pdf",
          contentType: "application/pdf",
        });
        labelPath = stored.path;
        labelName = stored.fileName;
      }
      const now = new Date().toISOString();
      const trackingUrl = carrier.toLowerCase().includes("usps")
        ? `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(tracking)}`
        : null;
      const { error: orderError } = await sb.from("web_orders").update({
        carrier,
        tracking_number: tracking,
        tracking_url: trackingUrl,
        label_cost_cents: cents,
        label_purchased_at: now,
        label_storage_path: labelPath,
        label_file_name: labelName,
        label_mime: labelPath ? "application/pdf" : null,
        label_origin: "bought",
        shipping_rate: { source: "pirate_ship", service: job.cheapest_service || carrier },
        updated_at: now,
      }).eq("id", order.id).eq("store_id", storeId);
      if (orderError) return json(500, { error: orderError.message });
      const { data: previous } = await sb.from("portal_expenses").select("id").eq("store_id", storeId).eq("order_id", order.id).eq("source", "manual_label").is("voided_at", null).maybeSingle();
      if (!previous) {
        const { data: owner } = await sb.from("store_settings").select("value").eq("store_id", storeId).eq("key", "online_payout_employee_id").maybeSingle();
        const employeeId = typeof owner?.value === "string" ? owner.value : null;
        const { error: expenseError } = await sb.from("portal_expenses").insert({
          store_id: storeId,
          spent_on: now.slice(0, 10),
          description: `Pirate Ship label ${order.order_no || order.id} — ${carrier}`,
          category: "Shipping",
          amount_cents: cents,
          needs_reimbursement: Boolean(employeeId),
          employee_id: employeeId,
          source: "manual_label",
          order_id: order.id,
        });
        if (expenseError) return json(500, { error: `Label saved, but the shipping expense failed: ${expenseError.message}` });
      }
      await sb.from("packing_label_jobs").update({
        status: "bought",
        tracking_number: tracking,
        label_path: labelPath,
        cheapest_cents: cents,
        updated_at: now,
      }).eq("id", job.id);
      return json(200, { ok: true });
    }

    if (action === "worker_failed") {
      await sb.from("packing_label_jobs").update({
        status: "failed",
        error: String(body.error || "Label server failed").slice(0, 240),
        updated_at: new Date().toISOString(),
      }).eq("id", body.job_id).eq("store_id", storeId);
      return json(200, { ok: true });
    }

    return json(400, { error: "unknown_worker_action" });
  }

  let staff;
  try { staff = (await staffFromEvent(event)).staff; }
  catch { return json(401, { error: "not_signed_in" }); }
  const storeId = staff.store_id;

  if (action === "status") {
    const { data: worker } = await sb.from("packing_label_workers").select("last_seen_at,status,detail,secret_hash").eq("store_id", storeId).maybeSingle();
    return json(200, {
      online: workerOnline(worker),
      status: worker?.status || "offline",
      detail: worker?.detail || null,
      configured: Boolean(worker?.secret_hash),
    });
  }

  if (action === "list") {
    const { data, error } = await sb.from("web_orders")
      .select("id,order_no,sku,channel,buyer_name,ship_city,ship_region,weight_on_file_lb,pack_condition,marketplace_title")
      .eq("store_id", storeId).eq("status", "paid").eq("fulfillment", "ship")
      .is("shipped_at", null).is("tracking_number", null)
      .order("paid_at", { ascending: true }).limit(80);
    if (error) return json(500, { error: error.message });
    return json(200, { orders: data || [] });
  }

  if (action === "setup_worker") {
    if (!["owner", "manager", "admin"].includes(String(staff.role || ""))) {
      const { data: admin } = await sb.from("portal_admins").select("user_id").eq("store_id", storeId).eq("user_id", staff.user_id).maybeSingle();
      if (!admin) return json(403, { error: "admin_only" });
    }
    const secret = randomBytes(24).toString("base64url");
    const { error } = await sb.from("packing_label_workers").upsert({
      store_id: storeId,
      secret_hash: hashSecret(secret),
      status: "offline",
      detail: "Waiting for the label computer",
      updated_at: new Date().toISOString(),
    });
    if (error) return json(500, { error: error.message });
    return json(200, { secret });
  }

  if (action === "quote") {
    const pack = packageReady(body);
    if (!pack) return json(400, { error: "Enter weight and box size." });
    const order = await loadOrder(sb, storeId, body.order_id);
    const blocked = orderReady(order);
    if (blocked) return json(400, { error: blocked });
    const { data: worker } = await sb.from("packing_label_workers").select("last_seen_at,status").eq("store_id", storeId).maybeSingle();
    if (!workerOnline(worker)) return json(503, { error: "The label computer is offline." });
    const { data: job, error } = await sb.from("packing_label_jobs").insert({
      store_id: storeId,
      order_id: order.id,
      status: "queued",
      ...pack,
      created_by: staff.user_id,
      created_by_name: staff.display_name || null,
    }).select("id,status").single();
    if (error) return json(500, { error: error.message });
    return json(200, { job });
  }

  if (action === "job") {
    const { data: job, error } = await sb.from("packing_label_jobs").select("id,status,cheapest_carrier,cheapest_service,cheapest_cents,tracking_number,label_path,error")
      .eq("store_id", storeId).eq("id", body.job_id).maybeSingle();
    if (error) return json(500, { error: error.message });
    if (!job) return json(404, { error: "job_not_found" });
    return json(200, { job });
  }

  if (action === "buy") {
    const { data: job } = await sb.from("packing_label_jobs").select("*").eq("store_id", storeId).eq("id", body.job_id).maybeSingle();
    if (!job || job.status !== "quoted" || !job.cheapest_cents) return json(409, { error: "No cheapest label is ready to buy." });
    const { data: worker } = await sb.from("packing_label_workers").select("last_seen_at,status").eq("store_id", storeId).maybeSingle();
    if (!workerOnline(worker)) return json(503, { error: "The label computer is offline." });
    const { error } = await sb.from("packing_label_jobs").update({ status: "buying", claimed_at: null, updated_at: new Date().toISOString() })
      .eq("id", job.id).eq("status", "quoted");
    if (error) return json(500, { error: error.message });
    return json(200, { ok: true });
  }

  return json(400, { error: "unknown_action" });
}

export default netlifyHandler("packing-labels", handle);
