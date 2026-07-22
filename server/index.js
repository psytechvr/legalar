import "./env.js"; // debe ser el primer import: carga .env antes de que otros módulos lean process.env
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import rateLimit from "@fastify/rate-limit";
import path from "path";
import { fileURLToPath } from "url";
import { q } from "./db.js";
import {
  authenticate, authenticateAdmin, issueUserToken, issueAdminToken, publicUser, httpError,
  register, login, adminLogin,
  requestUserPasswordReset, requestAdminPasswordReset, resetPassword,
  changeUserPassword, changeAdminPassword,
  hashPassword, validatePasswordStrength,
} from "./auth.js";
import * as googleAuth from "./googleAuth.js";
import { initSources, sourcesStatus, toolDefinitions } from "./mcp/registry.js";
import { handleChat } from "./chat.js";
import { entitlement, usageAllowed, createSubscription, handleMpWebhook } from "./billing.js";
import { hasApiKey } from "./openrouter.js";
import { registerAdminRoutes } from "./admin.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || "info" } });

// Solo las rutas que declaran explícitamente `config.rateLimit` quedan
// limitadas (global: false) — hoy eso es únicamente el set de auth sensible
// (registro, login, olvidé-mi-contraseña, reset) para protegerlas de abuso.
await app.register(rateLimit, { global: false });

app.register(fastifyStatic, { root: path.join(__dirname, "..", "web") });

app.setErrorHandler((err, req, reply) => {
  const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
  if (status >= 500) req.log.error(err);
  reply.code(status).send({ error: status >= 500 ? "Error interno." : err.message });
});

// Bootstrap: si todavía no hay ningún admin de plataforma, LEGALAR_BOOTSTRAP_ADMIN_EMAIL
// + _PASSWORD (si están seteadas) crean el primero automáticamente. Sin esto
// nadie podría entrar nunca a /admin la primera vez. Es seguro dejarlas puestas
// después: esto solo actúa mientras la tabla esté vacía.
{
  const email = (process.env.LEGALAR_BOOTSTRAP_ADMIN_EMAIL || "").trim().toLowerCase();
  const password = process.env.LEGALAR_BOOTSTRAP_ADMIN_PASSWORD || "";
  if (email && q.countPlatformAdmins.get().n === 0) {
    if (!password) {
      app.log.warn("[auth] LEGALAR_BOOTSTRAP_ADMIN_EMAIL está seteada pero falta LEGALAR_BOOTSTRAP_ADMIN_PASSWORD — no se creó el admin inicial.");
    } else {
      try {
        validatePasswordStrength(password);
        q.createPlatformAdmin.run(email, null, hashPassword(password), "bootstrap");
        app.log.info(`[auth] admin de plataforma inicial creado: ${email}`);
      } catch (err) {
        app.log.error(`[auth] no se pudo crear el admin inicial: ${err.message}`);
      }
    }
  }
}

app.get("/admin", (req, reply) => reply.redirect("/admin/"));

// ---- Estado público (el login lo consulta para saber si mostrar "Continuar
// con Google" — hoy siempre false; ver GOOGLE_OAUTH_ENABLED en googleAuth.js) ----
app.get("/api/auth/status", () => ({ googleEnabled: googleAuth.isEnabled() }));

// ============================================================================
// Auth — tenant (email/contraseña). Público salvo change-password.
// ============================================================================

const AUTH_RATE_LIMIT = { max: 10, timeWindow: "15 minutes" };
const RESET_RATE_LIMIT = { max: 5, timeWindow: "1 hour" };

app.post("/api/auth/register", { config: { rateLimit: AUTH_RATE_LIMIT } }, async (req) => register(req.body || {}));
app.post("/api/auth/login", { config: { rateLimit: AUTH_RATE_LIMIT } }, async (req) => login(req.body || {}));

app.post("/api/auth/forgot-password", { config: { rateLimit: RESET_RATE_LIMIT } }, async (req) => {
  requestUserPasswordReset(req.body?.email);
  // Respuesta siempre genérica — nunca reveles si el email existe o no.
  return { ok: true, message: "Si el email está registrado, vas a poder crear una contraseña nueva con el link que generamos." };
});

// Un solo endpoint de reset sirve para tenants y admins: el token guarda a qué
// cuenta pertenece (ver auth.js → resetPassword).
app.post("/api/auth/reset-password", { config: { rateLimit: RESET_RATE_LIMIT } }, async (req) => {
  resetPassword(req.body || {});
  return { ok: true };
});

app.post("/api/auth/change-password", { config: { rateLimit: AUTH_RATE_LIMIT } }, async (req) => {
  const { user } = authenticate(req);
  changeUserPassword(user, req.body || {});
  return { ok: true };
});

// ============================================================================
// Auth — admin de plataforma (email/contraseña). Login y forgot son públicos;
// no hay registro propio — los admins los crea otro admin desde /api/admin/*.
// ============================================================================

app.post("/api/admin/auth/login", { config: { rateLimit: AUTH_RATE_LIMIT } }, async (req) => adminLogin(req.body || {}));

app.post("/api/admin/auth/forgot-password", { config: { rateLimit: RESET_RATE_LIMIT } }, async (req) => {
  requestAdminPasswordReset(req.body?.email);
  return { ok: true, message: "Si el email está registrado, vas a poder crear una contraseña nueva con el link que generamos." };
});

app.post("/api/admin/auth/change-password", { config: { rateLimit: AUTH_RATE_LIMIT } }, async (req) => {
  const { admin } = authenticateAdmin(req);
  changeAdminPassword(admin, req.body || {});
  return { ok: true };
});

// ============================================================================
// Login con Google — DESHABILITADO (código intacto, ver googleAuth.isEnabled).
// Las rutas ni se registran mientras la flag esté apagada, así que devuelven
// 404 en vez de intentar cualquier cosa a medias.
// ============================================================================

if (googleAuth.isEnabled()) {
  const APP_URL = (process.env.LEGALAR_APP_URL || "http://localhost:3000").replace(/\/$/, "");

  app.get("/api/auth/google/start", (req, reply) => {
    const appName = req.query.app === "admin" ? "admin" : "user";
    const state = googleAuth.signState(appName);
    reply.redirect(googleAuth.buildAuthUrl(state));
  });

  app.get("/api/auth/google/callback", async (req, reply) => {
    const back = (appName, hashQuery) => reply.redirect(`${APP_URL}/${appName === "admin" ? "admin/" : ""}#/oauth${hashQuery}`);

    const appName = googleAuth.verifyState(req.query.state) || "user";
    if (req.query.error) return back(appName, "?error=access_denied");
    if (!req.query.state || !googleAuth.verifyState(req.query.state)) return back(appName, "?error=invalid_state");

    let profile;
    try {
      profile = await googleAuth.exchangeCode(req.query.code);
    } catch (err) {
      req.log.warn(`[google-auth] ${err.message}`);
      return back(appName, "?error=google_auth_failed");
    }

    if (appName === "admin") {
      const admin = q.getPlatformAdminByEmail.get(profile.email);
      if (!admin) return back("admin", "?error=not_whitelisted");
      q.setAdminGoogleSub.run(profile.sub, admin.id);
      const { token } = issueAdminToken(admin);
      return back("admin", `?token=${token}`);
    }

    const user = q.getUserByEmail.get(profile.email);
    if (!user) return back("user", "?error=not_whitelisted");
    q.setUserGoogleSub.run(profile.sub, user.id);
    const { token } = issueUserToken(user);
    return back("user", `?token=${token}`);
  });

  app.log.info("[auth] Google OAuth habilitado (GOOGLE_OAUTH_ENABLED=true).");
}

// ---- Webhook Mercado Pago (público; siempre 200 para evitar reintentos infinitos) ----
app.post("/api/webhooks/mercadopago", async (req, reply) => {
  handleMpWebhook(req.body, req.log); // fire and forget
  reply.code(200).send({ received: true });
});

// ---- Rutas autenticadas (tenant-facing) ----
function auth(handler) {
  return async (req, reply) => {
    const ctx = authenticate(req);
    return handler(ctx, req, reply);
  };
}

app.get("/api/me", auth(({ user, tenant }) => ({
  user: publicUser(user),
  tenant: {
    id: tenant.id,
    name: tenant.name,
    plan: tenant.plan,
    subscriptionStatus: tenant.subscription_status,
    trialEndsAt: tenant.trial_ends_at,
  },
  entitlement: entitlement(tenant),
  usage: usageAllowed(tenant),
  openrouterConfigured: hasApiKey(),
})));

app.get("/api/sources", auth(() => ({ sources: sourcesStatus() })));

app.get("/api/conversations", auth(({ user, tenant }) =>
  ({ conversations: q.listConversations.all(tenant.id, user.id) })));

app.get("/api/conversations/:id", auth(({ tenant }, req) => {
  const conv = q.getConversation.get(Number(req.params.id), tenant.id);
  if (!conv) throw httpError(404, "Conversación inexistente.");
  const messages = q.listMessages.all(conv.id).map((m) => ({
    role: m.role,
    content: JSON.parse(m.content),
    createdAt: m.created_at,
  }));
  return { conversation: { id: conv.id, title: conv.title }, messages };
}));

app.delete("/api/conversations/:id", auth(({ tenant }, req) => {
  q.deleteConversation.run(Number(req.params.id), tenant.id);
  return { ok: true };
}));

app.post("/api/billing/subscribe", auth(async ({ user, tenant }) => createSubscription(tenant, user)));

app.post("/api/chat", auth(async ({ user, tenant }, req, reply) => {
  const ent = entitlement(tenant);
  if (!ent.ok) throw httpError(402, "La prueba gratuita terminó. Activá tu suscripción para seguir usando LegalAR.");
  const usage = usageAllowed(tenant);
  if (!usage.ok) throw httpError(429, `Alcanzaste el límite mensual de ${usage.limit} consultas de tu plan.`);
  await handleChat({ tenant, user, body: req.body || {}, res: reply, log: req.log });
  return reply; // la respuesta SSE ya fue enviada por handleChat
}));

// ---- Admin dashboard (/api/admin/*) ----
registerAdminRoutes(app);

// SPA fallback: /admin/* vuelve a la app de admin, todo lo demás a la de tenant.
app.setNotFoundHandler((req, reply) => {
  if (req.raw.url?.startsWith("/api/")) return reply.code(404).send({ error: "No encontrado." });
  if (req.raw.url?.startsWith("/admin")) return reply.sendFile("admin/index.html");
  return reply.sendFile("index.html");
});

const start = async () => {
  // Escuchamos de inmediato; los conectores se inicializan en segundo plano para
  // que una fuente lenta (p. ej. SAIJ, con arranque de OCR) no demore el arranque.
  await app.listen({ port: PORT, host: "0.0.0.0" });
  app.log.info("[mcp] iniciando conectores en segundo plano…");
  initSources(app.log).then(() => {
    const ok = sourcesStatus().filter((s) => s.status === "ok").length;
    app.log.info(`[mcp] ${ok}/${sourcesStatus().length} fuentes activas, ${toolDefinitions().length} herramientas disponibles`);
  });
};

start().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
