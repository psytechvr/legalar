import axios from "axios";
import { q } from "./db.js";

const MP_TOKEN = process.env.MP_ACCESS_TOKEN || "";
const PRICE_ARS = Number(process.env.LEGALAR_PRICE_ARS || 45000);
const APP_URL = process.env.LEGALAR_APP_URL || "http://localhost:3000";

export function entitlement(tenant) {
  const now = new Date();
  if (tenant.subscription_status === "active") return { ok: true, reason: "active" };
  if (tenant.subscription_status === "trialing" && new Date(tenant.trial_ends_at + "Z") > now) {
    const daysLeft = Math.ceil((new Date(tenant.trial_ends_at + "Z") - now) / 86_400_000);
    return { ok: true, reason: "trial", daysLeft };
  }
  return { ok: false, reason: tenant.subscription_status === "trialing" ? "trial_expired" : tenant.subscription_status };
}

// monthly_message_limit <= 0 significa tarifa plana (sin límite de consultas).
export function usageAllowed(tenant) {
  const u = q.monthlyUsage.get(tenant.id);
  const unlimited = tenant.monthly_message_limit <= 0;
  return {
    ok: unlimited || u.messages < tenant.monthly_message_limit,
    unlimited,
    used: u.messages,
    limit: unlimited ? null : tenant.monthly_message_limit,
    tokens: { input: u.input_tokens, output: u.output_tokens },
    toolCalls: u.tool_calls,
  };
}

// Crea una suscripción (preapproval) en Mercado Pago y devuelve el link de pago.
// Sin MP_ACCESS_TOKEN configurado, opera en "modo demo": activa la suscripción directamente.
export async function createSubscription(tenant, user) {
  if (!MP_TOKEN) {
    q.setSubscription.run("pro", "active", `demo-${tenant.id}`, tenant.id);
    return { demo: true, message: "Suscripción activada en modo demo (configurá MP_ACCESS_TOKEN para cobrar de verdad)." };
  }
  const { data } = await axios.post(
    "https://api.mercadopago.com/preapproval",
    {
      reason: `LegalAR — suscripción mensual (${tenant.name})`,
      external_reference: String(tenant.id),
      payer_email: user.email,
      auto_recurring: {
        frequency: 1,
        frequency_type: "months",
        transaction_amount: PRICE_ARS,
        currency_id: "ARS",
      },
      back_url: `${APP_URL}/#/cuenta`,
      status: "pending",
    },
    { headers: { Authorization: `Bearer ${MP_TOKEN}` } }
  );
  q.setSubscription.run(tenant.plan, tenant.subscription_status, data.id, tenant.id);
  return { init_point: data.init_point, preapproval_id: data.id };
}

// Webhook de Mercado Pago: ante cualquier evento de preapproval, re-consultamos
// el estado real contra la API (nunca confiamos en el payload entrante).
export async function handleMpWebhook(body, log) {
  if (!MP_TOKEN) return;
  const preapprovalId = body?.data?.id;
  if (!preapprovalId) return;
  try {
    const { data } = await axios.get(`https://api.mercadopago.com/preapproval/${preapprovalId}`, {
      headers: { Authorization: `Bearer ${MP_TOKEN}` },
    });
    const tenant =
      q.tenantByPreapproval.get(preapprovalId) ||
      (data.external_reference ? q.getTenant.get(Number(data.external_reference)) : null);
    if (!tenant) return;
    const map = { authorized: ["pro", "active"], paused: ["pro", "past_due"], cancelled: ["canceled", "canceled"] };
    const [plan, status] = map[data.status] || [tenant.plan, tenant.subscription_status];
    q.setSubscription.run(plan, status, preapprovalId, tenant.id);
    log?.info?.(`[billing] tenant ${tenant.id} -> ${status} (mp:${data.status})`);
  } catch (err) {
    log?.warn?.(`[billing] webhook error: ${err?.message || err}`);
  }
}
