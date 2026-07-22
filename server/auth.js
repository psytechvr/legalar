import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { q } from "./db.js";

// Si falta, generamos uno para no bloquear el arranque — pero todas las
// sesiones (incluida /admin) se invalidan en cada reinicio del proceso.
// En producción, seteá LEGALAR_JWT_SECRET explícitamente.
if (!process.env.LEGALAR_JWT_SECRET) {
  process.stderr.write("[auth] LEGALAR_JWT_SECRET no está seteada — usando un secreto aleatorio temporal.\n");
}
const JWT_SECRET = process.env.LEGALAR_JWT_SECRET || crypto.randomBytes(32).toString("hex");
const TOKEN_TTL = "30d";
const APP_URL = (process.env.LEGALAR_APP_URL || "http://localhost:3000").replace(/\/$/, "");
const BCRYPT_ROUNDS = 10;

// ---------------------------------------------------------------------------
// Contraseñas
// ---------------------------------------------------------------------------

export function hashPassword(password) {
  return bcrypt.hashSync(password, BCRYPT_ROUNDS);
}

export function verifyPassword(password, hash) {
  return Boolean(hash) && bcrypt.compareSync(String(password || ""), hash);
}

export function validatePasswordStrength(password) {
  if (typeof password !== "string" || password.length < 8) {
    throw httpError(400, "La contraseña debe tener al menos 8 caracteres.");
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw httpError(400, "La contraseña debe incluir al menos una letra y un número.");
  }
}

function normalizeEmail(raw) {
  const email = String(raw || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw httpError(400, "Email inválido.");
  return email;
}

// ---------------------------------------------------------------------------
// Registro y login — tenants (clientes/estudios)
// ---------------------------------------------------------------------------

// Autoregistro: cualquiera puede crear su propio estudio con trial de 14 días.
// Un admin de plataforma también puede pre-cargar usuarios desde /admin (con o
// sin contraseña inicial) — ver admin.js.
export function register({ email, password, fullName, firmName }) {
  email = normalizeEmail(email);
  validatePasswordStrength(password);
  if (!fullName?.trim()) throw httpError(400, "Falta el nombre completo.");
  if (q.getUserByEmailAny.get(email)) throw httpError(409, "Ya existe una cuenta con ese email.");

  const tenantInfo = q.createTenant.run(firmName?.trim() || `Estudio de ${fullName.trim()}`);
  const hash = hashPassword(password);
  const userInfo = q.createUser.run(tenantInfo.lastInsertRowid, email, hash, fullName.trim(), "admin", null);
  return issueUserToken(q.getUser.get(userInfo.lastInsertRowid));
}

export function login({ email, password }) {
  const user = q.getUserByEmail.get(normalizeEmailLoose(email));
  if (!user) throw httpError(401, "Email o contraseña incorrectos.");
  if (!user.password_hash) {
    throw httpError(401, 'Esta cuenta todavía no tiene contraseña. Usá "¿Olvidaste tu contraseña?" para crear una.');
  }
  if (!verifyPassword(password, user.password_hash)) throw httpError(401, "Email o contraseña incorrectos.");
  return issueUserToken(user);
}

// ---------------------------------------------------------------------------
// Login — admins de plataforma (nunca autoregistro; los crea otro admin)
// ---------------------------------------------------------------------------

export function adminLogin({ email, password }) {
  const admin = q.getPlatformAdminByEmail.get(normalizeEmailLoose(email));
  if (!admin) throw httpError(401, "Email o contraseña incorrectos.");
  if (!admin.password_hash) {
    throw httpError(401, 'Esta cuenta todavía no tiene contraseña. Usá "¿Olvidaste tu contraseña?" para crear una.');
  }
  if (!verifyPassword(password, admin.password_hash)) throw httpError(401, "Email o contraseña incorrectos.");
  return issueAdminToken(admin);
}

function normalizeEmailLoose(raw) {
  // Para login: no queremos revelar "email inválido" vs "contraseña incorrecta".
  return String(raw || "").trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Reset de contraseña ("olvidé mi contraseña" + activar cuentas sin password
// inicial). El link nunca se muestra en la respuesta HTTP — se loguea server-side
// (reemplazar por un envío de email real en producción; ver README).
// ---------------------------------------------------------------------------

function hashToken(rawToken) {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function createResetLink({ accountType, accountId, email, appBasePath }) {
  q.invalidatePendingResetTokens.run(accountType, accountId);
  const rawToken = crypto.randomBytes(32).toString("hex");
  q.createResetToken.run(accountType, accountId, hashToken(rawToken));
  const link = `${APP_URL}${appBasePath}#/reset-password?token=${rawToken}`;
  // TODO(producción): enviar `link` por email (SMTP/SendGrid/Resend/etc.) en vez
  // de solo loguearlo. Sin proveedor de email configurado, esta es la única forma
  // de completar el flujo hoy — ver el link en los logs del servidor.
  process.stderr.write(`[auth] link de reset de contraseña para ${email}: ${link}\n`);
  return link;
}

// Nunca reveles si el email existe: el caller siempre debe responder con un
// mensaje genérico sin importar el valor de retorno de estas dos funciones.
export function requestUserPasswordReset(email) {
  const user = q.getUserByEmailAny.get(String(email || "").trim().toLowerCase());
  if (!user || user.disabled_at) return false;
  createResetLink({ accountType: "user", accountId: user.id, email: user.email, appBasePath: "/" });
  return true;
}

export function requestAdminPasswordReset(email) {
  const admin = q.getPlatformAdminByEmail.get(String(email || "").trim().toLowerCase());
  if (!admin) return false;
  createResetLink({ accountType: "admin", accountId: admin.id, email: admin.email, appBasePath: "/admin/" });
  return true;
}

export function resetPassword({ token, newPassword }) {
  if (!token) throw httpError(400, "Falta el token.");
  validatePasswordStrength(newPassword);
  const row = q.getValidResetToken.get(hashToken(String(token)));
  if (!row) throw httpError(400, "El link para restablecer la contraseña venció o ya se usó. Pedí uno nuevo.");
  const hash = hashPassword(newPassword);
  if (row.account_type === "admin") q.setAdminPassword.run(hash, row.account_id);
  else q.setUserPassword.run(hash, row.account_id);
  q.markResetTokenUsed.run(row.id);
  return { accountType: row.account_type };
}

// ---------------------------------------------------------------------------
// Cambiar contraseña (usuario ya autenticado)
// ---------------------------------------------------------------------------

export function changeUserPassword(user, { currentPassword, newPassword }) {
  if (!verifyPassword(currentPassword, user.password_hash)) throw httpError(401, "La contraseña actual no es correcta.");
  validatePasswordStrength(newPassword);
  q.setUserPassword.run(hashPassword(newPassword), user.id);
}

export function changeAdminPassword(admin, { currentPassword, newPassword }) {
  if (!verifyPassword(currentPassword, admin.password_hash)) throw httpError(401, "La contraseña actual no es correcta.");
  validatePasswordStrength(newPassword);
  q.setAdminPassword.run(hashPassword(newPassword), admin.id);
}

// ---------------------------------------------------------------------------
// Sesión (JWT) — sin cambios respecto al mecanismo anterior, sea cual sea el
// método de login que emitió el token.
// ---------------------------------------------------------------------------

export function issueUserToken(user) {
  const token = jwt.sign({ uid: user.id, tid: user.tenant_id }, JWT_SECRET, { expiresIn: TOKEN_TTL });
  return { token, user: publicUser(user) };
}

export function issueAdminToken(admin) {
  const token = jwt.sign({ admin: true, aid: admin.id }, JWT_SECRET, { expiresIn: TOKEN_TTL });
  return { token, admin: publicAdmin(admin) };
}

export function publicUser(user) {
  return { id: user.id, email: user.email, fullName: user.full_name, role: user.role, tenantId: user.tenant_id };
}

export function publicAdmin(admin) {
  return { id: admin.id, email: admin.email, fullName: admin.full_name };
}

function bearerToken(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) throw httpError(401, "No autenticado.");
  return header.slice(7);
}

function verify(req) {
  try {
    return jwt.verify(bearerToken(req), JWT_SECRET);
  } catch {
    throw httpError(401, "Sesión expirada. Volvé a iniciar sesión.");
  }
}

// Para las rutas del tenant-facing app (/api/*, salvo /api/admin/*).
export function authenticate(req) {
  const payload = verify(req);
  if (payload.admin) throw httpError(403, "Este token es de administrador, no de usuario.");
  const user = q.getUser.get(payload.uid);
  if (!user || user.disabled_at) throw httpError(401, "Usuario inexistente o deshabilitado.");
  const tenant = q.getTenant.get(user.tenant_id);
  return { user, tenant };
}

// Para las rutas del admin dashboard (/api/admin/*).
export function authenticateAdmin(req) {
  const payload = verify(req);
  if (!payload.admin) throw httpError(403, "Este token no tiene permisos de administrador.");
  const admin = q.getPlatformAdmin.get(payload.aid);
  if (!admin) throw httpError(401, "Administrador inexistente.");
  return { admin };
}

export function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}
