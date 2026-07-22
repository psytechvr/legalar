import { q, deleteUserCascade } from "./db.js";
import {
  authenticateAdmin, publicAdmin, httpError,
  hashPassword, validatePasswordStrength,
} from "./auth.js";
import { listToolCapableModels, hasApiKey, getDefaultModel, setDefaultModel } from "./openrouter.js";

function adminAuth(handler) {
  return async (req, reply) => {
    const ctx = authenticateAdmin(req);
    return handler(ctx, req, reply);
  };
}

function normalizeEmail(raw) {
  const email = String(raw || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw httpError(400, "Email inválido.");
  return email;
}

// 0 (o negativo) en monthly_message_limit significa tarifa plana. Si no viene
// "unlimited", usa el límite pedido (o el default de la tabla si no se pasó nada).
function parseMessageLimit(body, fallback = 500) {
  if (body?.unlimited) return 0;
  if (body?.messageLimit === undefined || body?.messageLimit === null || body?.messageLimit === "") return fallback;
  const n = Number(body.messageLimit);
  if (!Number.isFinite(n) || n <= 0) throw httpError(400, "El límite mensual debe ser un número mayor a 0 (o marcar tarifa plana).");
  return Math.round(n);
}

export function registerAdminRoutes(app) {
  app.get("/api/admin/me", adminAuth(({ admin }) => ({ admin: publicAdmin(admin) })));

  app.get("/api/admin/whitelist", adminAuth(() => ({
    admins: q.listPlatformAdmins.all().map((a) => ({
      id: a.id, email: a.email, fullName: a.full_name,
      activated: Boolean(a.password_hash), invitedBy: a.invited_by, createdAt: a.created_at,
    })),
    users: q.listUsersWithTenant.all().map((u) => ({
      id: u.id, email: u.email, fullName: u.full_name, role: u.role,
      activated: Boolean(u.activated), disabled: Boolean(u.disabled_at),
      invitedBy: u.invited_by, createdAt: u.created_at,
      tenantId: u.tenant_id, tenantName: u.tenant_name,
      tenantPlan: u.tenant_plan, trialEndsAt: u.tenant_trial_ends_at,
    })),
  })));

  // La contraseña es opcional: si se pasa, el admin nuevo ya puede entrar con
  // eso; si no, queda sin password_hash y tiene que usar "¿Olvidaste tu
  // contraseña?" en /admin para crear la suya (mismo mecanismo que usa
  // requestAdminPasswordReset más abajo, por si ya existe y hay que resetearla).
  app.post("/api/admin/whitelist/admins", adminAuth(({ admin }, req) => {
    const email = normalizeEmail(req.body?.email);
    const fullName = req.body?.fullName?.trim() || null;
    const password = req.body?.password?.trim() || null;
    if (password) validatePasswordStrength(password);
    if (q.getPlatformAdminByEmail.get(email)) throw httpError(409, "Ese email ya es admin.");
    q.createPlatformAdmin.run(email, fullName, password ? hashPassword(password) : null, admin.email);
    return { ok: true };
  }));

  app.delete("/api/admin/whitelist/admins/:id", adminAuth((_, req) => {
    const id = Number(req.params.id);
    if (q.countPlatformAdmins.get().n <= 1) {
      throw httpError(400, "No se puede quitar al último administrador de la plataforma.");
    }
    q.deletePlatformAdmin.run(id);
    return { ok: true };
  }));

  // Servicio cerrado (no expuesto a internet en general): el admin fija la
  // contraseña directamente en vez de mandar un link de reset.
  app.post("/api/admin/whitelist/admins/:id/set-password", adminAuth((_, req) => {
    const target = q.getPlatformAdmin.get(Number(req.params.id));
    if (!target) throw httpError(404, "Administrador inexistente.");
    const password = String(req.body?.password || "");
    validatePasswordStrength(password);
    q.setAdminPassword.run(hashPassword(password), target.id);
    return { ok: true };
  }));

  // Da de alta un cliente: crea su estudio (tenant, trial de 7 días) y lo agrega
  // a la whitelist. Igual que con admins, la contraseña es opcional.
  app.post("/api/admin/whitelist/users", adminAuth(({ admin }, req) => {
    const email = normalizeEmail(req.body?.email);
    const fullName = req.body?.fullName?.trim();
    const firmName = req.body?.firmName?.trim();
    const password = req.body?.password?.trim() || null;
    if (!fullName) throw httpError(400, "Falta el nombre completo.");
    if (password) validatePasswordStrength(password);
    if (q.getUserByEmailAny.get(email)) throw httpError(409, "Ese email ya está en la whitelist.");
    const messageLimit = parseMessageLimit(req.body);

    const tenantInfo = q.createTenant.run(firmName || `Estudio de ${fullName}`);
    if (messageLimit !== 500) q.setMessageLimit.run(messageLimit, tenantInfo.lastInsertRowid);
    const userInfo = q.createUser.run(
      tenantInfo.lastInsertRowid, email, password ? hashPassword(password) : null, fullName, "admin", admin.email
    );
    return { ok: true, userId: userInfo.lastInsertRowid, tenantId: tenantInfo.lastInsertRowid };
  }));

  app.post("/api/admin/whitelist/users/:id/disable", adminAuth((_, req) => {
    q.disableUser.run(Number(req.params.id));
    return { ok: true };
  }));

  app.post("/api/admin/whitelist/users/:id/enable", adminAuth((_, req) => {
    q.enableUser.run(Number(req.params.id));
    return { ok: true };
  }));

  // Fija (o cambia) la contraseña de un cliente directamente — cubre tanto
  // cuentas que dependían solo de Google OAuth como un reset a pedido.
  app.post("/api/admin/whitelist/users/:id/set-password", adminAuth((_, req) => {
    const target = q.getUser.get(Number(req.params.id));
    if (!target) throw httpError(404, "Usuario inexistente.");
    const password = String(req.body?.password || "");
    validatePasswordStrength(password);
    q.setUserPassword.run(hashPassword(password), target.id);
    return { ok: true };
  }));

  // Borra al cliente y todo lo suyo (conversaciones, uso, y su estudio si no
  // queda nadie más en él). Irreversible.
  app.delete("/api/admin/whitelist/users/:id", adminAuth((_, req) => {
    const ok = deleteUserCascade(Number(req.params.id));
    if (!ok) throw httpError(404, "Usuario inexistente.");
    return { ok: true };
  }));

  app.get("/api/admin/tenants", adminAuth(() => ({
    tenants: q.listTenants.all().map((t) => ({
      id: t.id, name: t.name, plan: t.plan, subscriptionStatus: t.subscription_status,
      trialEndsAt: t.trial_ends_at, createdAt: t.created_at,
      monthlyMessageLimit: t.monthly_message_limit,
      usage: q.monthlyUsage.get(t.id),
    })),
  })));

  app.post("/api/admin/tenants/:id/limit", adminAuth((_, req) => {
    const messageLimit = parseMessageLimit(req.body, null);
    if (messageLimit === null) throw httpError(400, "Falta el límite (o marcar tarifa plana).");
    q.setMessageLimit.run(messageLimit, Number(req.params.id));
    return { ok: true, monthlyMessageLimit: messageLimit };
  }));

  app.get("/api/admin/models", adminAuth(async () => {
    if (!hasApiKey()) return { models: [], configured: false };
    return { models: await listToolCapableModels(), configured: true };
  }));

  app.get("/api/admin/settings", adminAuth(() => ({ defaultModel: getDefaultModel() })));

  app.post("/api/admin/settings/model", adminAuth((_, req) => {
    const model = String(req.body?.model || "").trim();
    if (!model) throw httpError(400, "Falta el id del modelo.");
    setDefaultModel(model);
    return { ok: true, defaultModel: model };
  }));
}
