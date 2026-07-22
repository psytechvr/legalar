import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.LEGALAR_DATA_DIR || path.join(__dirname, "..", "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, "legalar.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  plan TEXT NOT NULL DEFAULT 'trial',            -- trial | pro | canceled
  trial_ends_at TEXT NOT NULL,
  subscription_status TEXT NOT NULL DEFAULT 'trialing', -- trialing | active | past_due | canceled
  mp_preapproval_id TEXT,                        -- id de suscripción en Mercado Pago
  monthly_message_limit INTEGER NOT NULL DEFAULT 500
);

-- Autenticación: email/contraseña (bcrypt) es el método activo. google_sub queda
-- en la tabla sin usarse — Google OAuth está deshabilitado pero no borrado, ver
-- googleAuth.js y GOOGLE_OAUTH_ENABLED. Un usuario puede autoregistrarse (crea su
-- propio tenant/estudio) o ser agregado por un admin desde /admin.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  google_sub TEXT UNIQUE,                        -- sin uso mientras Google OAuth esté deshabilitado
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',            -- admin | member (rol dentro del estudio)
  disabled_at TEXT,                              -- revocado por un admin de plataforma
  invited_by TEXT,                                -- email del admin que lo agregó, si no se autoregistró
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Admins de la plataforma (no pertenecen a un estudio/tenant). Gestionan la
-- whitelist y la configuración global (modelo de IA por defecto, etc.) desde /admin.
-- Solo se crean vía otro admin (o el bootstrap inicial) — nunca autoregistro.
CREATE TABLE IF NOT EXISTS platform_admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT,
  password_hash TEXT,
  google_sub TEXT UNIQUE,                        -- sin uso mientras Google OAuth esté deshabilitado
  invited_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Tokens de "olvidé mi contraseña" / activación de cuenta. account_type distingue
-- entre la tabla users y platform_admins. Se guarda un hash del token (nunca el
-- token en texto plano), de un solo uso, con expiración corta.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_type TEXT NOT NULL CHECK (account_type IN ('user','admin')),
  account_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_reset_tokens_account ON password_reset_tokens(account_type, account_id);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL DEFAULT 'Nueva consulta',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                            -- user | assistant
  content TEXT NOT NULL,                         -- JSON: bloques de contenido del API
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  conversation_id INTEGER,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_conv_tenant ON conversations(tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_usage_tenant ON usage_log(tenant_id, created_at);
`);

// Migración: modelo de OpenRouter preferido por estudio.
try {
  db.exec(`ALTER TABLE tenants ADD COLUMN preferred_model TEXT`);
} catch {
  /* la columna ya existe */
}

// Migración: pasaje de auth por contraseña a Google OAuth. SQLite no permite
// alterar constraints de una columna existente, así que si detectamos el
// esquema viejo (password_hash NOT NULL, sin google_sub) recreamos la tabla
// preservando los datos.
{
  const cols = db.prepare(`PRAGMA table_info(users)`).all();
  const passwordCol = cols.find((c) => c.name === "password_hash");
  const hasGoogleSub = cols.some((c) => c.name === "google_sub");
  if (passwordCol?.notnull === 1 || !hasGoogleSub) {
    // conversations/usage_log referencian users(id) por FK — hay que soltar la
    // verificación mientras recreamos la tabla, si no SQLite rechaza el DROP.
    db.pragma("foreign_keys = OFF");
    db.transaction(() => {
      db.exec(`
        CREATE TABLE users_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL REFERENCES tenants(id),
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT,
          google_sub TEXT UNIQUE,
          full_name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'admin',
          disabled_at TEXT,
          invited_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO users_new (id, tenant_id, email, password_hash, full_name, role, created_at)
          SELECT id, tenant_id, email, password_hash, full_name, role, created_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
      `);
    })();
    db.pragma("foreign_keys = ON");
  }
}

// Migración: platform_admins necesita password_hash para login por email/contraseña.
try {
  db.exec(`ALTER TABLE platform_admins ADD COLUMN password_hash TEXT`);
} catch {
  /* la columna ya existe */
}

export const q = {
  createTenant: db.prepare(
    `INSERT INTO tenants (name, trial_ends_at) VALUES (?, datetime('now', '+7 days'))`
  ),
  getTenant: db.prepare(`SELECT * FROM tenants WHERE id = ?`),
  listTenants: db.prepare(`SELECT * FROM tenants ORDER BY created_at DESC`),

  // Alta de un cliente: por autoregistro (password_hash ya viene con valor) o
  // por un admin desde /admin (puede o no fijar contraseña de entrada).
  createUser: db.prepare(
    `INSERT INTO users (tenant_id, email, password_hash, full_name, role, invited_by) VALUES (?, ?, ?, ?, ?, ?)`
  ),
  getUserByEmail: db.prepare(`SELECT * FROM users WHERE email = ? AND disabled_at IS NULL`),
  getUserByEmailAny: db.prepare(`SELECT * FROM users WHERE email = ?`), // incluye deshabilitados (para reset de password)
  getUser: db.prepare(`SELECT * FROM users WHERE id = ?`),
  listUsersWithTenant: db.prepare(`
    SELECT u.id, u.email, u.full_name, u.role, u.disabled_at, u.invited_by, u.created_at,
           u.password_hash IS NOT NULL AS activated,
           t.id AS tenant_id, t.name AS tenant_name, t.plan AS tenant_plan, t.trial_ends_at AS tenant_trial_ends_at
    FROM users u JOIN tenants t ON t.id = u.tenant_id
    ORDER BY u.created_at DESC
  `),
  setUserGoogleSub: db.prepare(`UPDATE users SET google_sub = ? WHERE id = ?`),
  setUserPassword: db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`),
  disableUser: db.prepare(`UPDATE users SET disabled_at = datetime('now') WHERE id = ?`),
  enableUser: db.prepare(`UPDATE users SET disabled_at = NULL WHERE id = ?`),

  // Admins de plataforma.
  createPlatformAdmin: db.prepare(
    `INSERT INTO platform_admins (email, full_name, password_hash, invited_by) VALUES (?, ?, ?, ?)`
  ),
  getPlatformAdminByEmail: db.prepare(`SELECT * FROM platform_admins WHERE email = ?`),
  getPlatformAdmin: db.prepare(`SELECT * FROM platform_admins WHERE id = ?`),
  listPlatformAdmins: db.prepare(`SELECT * FROM platform_admins ORDER BY created_at DESC`),
  setAdminGoogleSub: db.prepare(`UPDATE platform_admins SET google_sub = ? WHERE id = ?`),
  setAdminPassword: db.prepare(`UPDATE platform_admins SET password_hash = ? WHERE id = ?`),
  deletePlatformAdmin: db.prepare(`DELETE FROM platform_admins WHERE id = ?`),
  countPlatformAdmins: db.prepare(`SELECT COUNT(*) AS n FROM platform_admins`),

  // Configuración global (p. ej. modelo de IA por defecto de la plataforma).
  getSetting: db.prepare(`SELECT value FROM platform_settings WHERE key = ?`),
  setSetting: db.prepare(
    `INSERT INTO platform_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ),

  // Reset de contraseña ("olvidé mi contraseña" y activación de cuentas
  // agregadas por un admin sin password inicial). Un solo uso, expira solo.
  createResetToken: db.prepare(
    `INSERT INTO password_reset_tokens (account_type, account_id, token_hash, expires_at)
     VALUES (?, ?, ?, datetime('now', '+1 hour'))`
  ),
  invalidatePendingResetTokens: db.prepare(
    `UPDATE password_reset_tokens SET used_at = datetime('now')
     WHERE account_type = ? AND account_id = ? AND used_at IS NULL`
  ),
  getValidResetToken: db.prepare(
    `SELECT * FROM password_reset_tokens
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`
  ),
  markResetTokenUsed: db.prepare(`UPDATE password_reset_tokens SET used_at = datetime('now') WHERE id = ?`),

  createConversation: db.prepare(
    `INSERT INTO conversations (tenant_id, user_id, title) VALUES (?, ?, ?)`
  ),
  getConversation: db.prepare(`SELECT * FROM conversations WHERE id = ? AND tenant_id = ?`),
  listConversations: db.prepare(
    `SELECT id, title, created_at, updated_at FROM conversations
     WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 100`
  ),
  touchConversation: db.prepare(
    `UPDATE conversations SET updated_at = datetime('now'), title = ? WHERE id = ?`
  ),
  deleteConversation: db.prepare(`DELETE FROM conversations WHERE id = ? AND tenant_id = ?`),

  addMessage: db.prepare(
    `INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)`
  ),
  listMessages: db.prepare(
    `SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id`
  ),

  logUsage: db.prepare(
    `INSERT INTO usage_log (tenant_id, user_id, conversation_id, input_tokens, output_tokens, cache_read_tokens, tool_calls)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ),
  monthlyUsage: db.prepare(
    `SELECT COUNT(*) AS messages, COALESCE(SUM(input_tokens),0) AS input_tokens,
            COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(tool_calls),0) AS tool_calls
     FROM usage_log WHERE tenant_id = ? AND created_at >= datetime('now', 'start of month')`
  ),

  setSubscription: db.prepare(
    `UPDATE tenants SET plan = ?, subscription_status = ?, mp_preapproval_id = COALESCE(?, mp_preapproval_id) WHERE id = ?`
  ),
  tenantByPreapproval: db.prepare(`SELECT * FROM tenants WHERE mp_preapproval_id = ?`),

  // <= 0 significa tarifa plana (sin límite de consultas mensuales) — ver billing.js.
  setMessageLimit: db.prepare(`UPDATE tenants SET monthly_message_limit = ? WHERE id = ?`),
};

// Borra un cliente y todo lo suyo (conversaciones, mensajes por cascada, uso,
// tokens de reset). Si era el último usuario de su estudio, borra el estudio
// también — en la práctica cada cliente tiene su propio estudio 1:1.
export const deleteUserCascade = db.transaction((userId) => {
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  if (!user) return false;
  db.prepare(`DELETE FROM usage_log WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM conversations WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM password_reset_tokens WHERE account_type = 'user' AND account_id = ?`).run(userId);
  db.prepare(`DELETE FROM users WHERE id = ?`).run(userId);
  const remaining = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?`).get(user.tenant_id).n;
  if (remaining === 0) db.prepare(`DELETE FROM tenants WHERE id = ?`).run(user.tenant_id);
  return true;
});

// El bootstrap del primer admin de plataforma (LEGALAR_BOOTSTRAP_ADMIN_EMAIL/
// _PASSWORD) vive en index.js: necesita bcrypt para hashear la contraseña, y
// evitamos que db.js dependa de auth.js (import circular).
