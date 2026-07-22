// Login con Google OAuth 2.0 (Authorization Code flow), server-side.
// No usa ninguna librería de Google: son 2 llamadas HTTP simples.
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.LEGALAR_JWT_SECRET;
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const APP_URL = (process.env.LEGALAR_APP_URL || "http://localhost:3000").replace(/\/$/, "");

export function isConfigured() {
  return Boolean(CLIENT_ID && CLIENT_SECRET);
}

// Flag maestra: Google OAuth está deshabilitado por decisión de producto (se
// volvió a email/contraseña), no por falta de credenciales. Todo el código de
// este archivo y sus rutas en index.js siguen intactos — para reactivarlo:
// 1) restaurar/confirmar GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET en .env
// 2) GOOGLE_OAUTH_ENABLED=true
// 3) reiniciar el servidor. No hace falta tocar código.
export function isEnabled() {
  return process.env.GOOGLE_OAUTH_ENABLED === "true" && isConfigured();
}

export function redirectUri() {
  return `${APP_URL}/api/auth/google/callback`;
}

// "state" viaja como JWT firmado propio (no como sesión server-side): evita
// tener que guardar estado entre el /start y el /callback, y Google nos lo
// devuelve tal cual. app: "user" | "admin" — a qué SPA volver después del login.
export function signState(app) {
  return jwt.sign({ app, nonce: Math.random().toString(36).slice(2) }, JWT_SECRET, { expiresIn: "10m" });
}

export function verifyState(state) {
  try {
    const payload = jwt.verify(state, JWT_SECRET);
    return payload.app === "admin" ? "admin" : "user";
  } catch {
    return null; // vencido, manipulado, o ausente
  }
}

export function buildAuthUrl(state) {
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: "openid email profile",
    access_type: "online",
    prompt: "select_account",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

class GoogleAuthError extends Error {}

// Intercambia el "code" por tokens y devuelve el perfil verificado del usuario.
export async function exchangeCode(code) {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) {
    throw new GoogleAuthError(`Google token endpoint respondió ${tokenRes.status}`);
  }
  const tokens = await tokenRes.json();
  if (!tokens.id_token) throw new GoogleAuthError("Google no devolvió id_token.");

  // El id_token llegó directo de Google por un canal servidor-a-servidor
  // autenticado con nuestro client_secret (no pasó por el navegador del
  // usuario), así que decodificarlo sin verificar firma es seguro acá. Igual
  // lo contrastamos contra el endpoint tokeninfo de Google como defensa extra
  // y para validar audience/expiración de forma explícita.
  const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokens.id_token)}`);
  if (!infoRes.ok) throw new GoogleAuthError("No se pudo validar el id_token con Google.");
  const claims = await infoRes.json();

  if (claims.aud !== CLIENT_ID) throw new GoogleAuthError("El id_token no corresponde a esta aplicación.");
  if (claims.email_verified !== "true" && claims.email_verified !== true) {
    throw new GoogleAuthError("El email de Google no está verificado.");
  }

  return {
    email: String(claims.email).trim().toLowerCase(),
    name: claims.name || claims.email,
    sub: claims.sub,
    picture: claims.picture || null,
  };
}

export { GoogleAuthError };
