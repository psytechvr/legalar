// Cliente mínimo para OpenRouter (API compatible con OpenAI: /chat/completions
// con function calling + streaming, /models con metadata de precio y capacidades).
import { q } from "./db.js";

const BASE_URL = "https://openrouter.ai/api/v1";
const APP_URL = process.env.LEGALAR_APP_URL || "http://localhost:3000";

export function apiKey() {
  return process.env.OPENROUTER_API_KEY || "";
}

export function hasApiKey() {
  return Boolean(apiKey());
}

function headers() {
  return {
    Authorization: `Bearer ${apiKey()}`,
    "Content-Type": "application/json",
    // Headers recomendados por OpenRouter para atribución en su ranking (opcionales).
    "HTTP-Referer": APP_URL,
    "X-Title": "LegalAR",
  };
}

// Fallback si el admin todavía no configuró ninguno.
const FALLBACK_MODEL = "anthropic/claude-sonnet-4.5";

// Único modelo de la plataforma: lo configura el admin desde /admin → Modelo
// de IA. Los estudios no eligen el suyo — usan siempre este.
export function getDefaultModel() {
  return q.getSetting.get("default_model")?.value || FALLBACK_MODEL;
}

export function setDefaultModel(modelId) {
  q.setSetting.run("default_model", modelId);
}

let modelsCache = null;
let modelsCacheAt = 0;
const MODELS_TTL_MS = 15 * 60 * 1000;

// Lista modelos de OpenRouter que soportan function calling (tools), con
// precio por millón de tokens. Cachea en memoria 15 minutos.
export async function listToolCapableModels() {
  const now = Date.now();
  if (modelsCache && now - modelsCacheAt < MODELS_TTL_MS) return modelsCache;
  const res = await fetch(`${BASE_URL}/models`, { headers: headers() });
  if (!res.ok) throw new Error(`OpenRouter /models respondió ${res.status}`);
  const data = await res.json();
  const models = (data.data || [])
    .filter((m) => (m.supported_parameters || []).includes("tools"))
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      contextLength: m.context_length || null,
      promptPricePerM: Number(m.pricing?.prompt || 0) * 1_000_000,
      completionPricePerM: Number(m.pricing?.completion || 0) * 1_000_000,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
  modelsCache = models;
  modelsCacheAt = now;
  return models;
}

class OpenRouterError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// Generador async: hace streaming de un chat completion y emite cada chunk
// JSON ya parseado (formato SSE estándar de OpenAI: "data: {...}" / "data: [DONE]").
export async function* streamChatCompletion({ model, messages, tools }) {
  if (!hasApiKey()) {
    throw new OpenRouterError("No hay una API key de OpenRouter configurada (OPENROUTER_API_KEY).", 401);
  }
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      model,
      messages,
      ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
      stream: true,
      stream_options: { include_usage: true },
    }),
  });

  if (!res.ok || !res.body) {
    let detail = "";
    try {
      const body = await res.json();
      detail = body?.error?.message || "";
    } catch { /* respuesta no era JSON */ }
    throw new OpenRouterError(detail || `OpenRouter respondió ${res.status}`, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop(); // línea incompleta, se completa en el próximo chunk

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue; // ignora comentarios/keep-alive (":")
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") return;
      try {
        yield JSON.parse(payload);
      } catch {
        // chunk parcial o malformado — se descarta, no debe tumbar el stream
      }
    }
  }
}

export { OpenRouterError };
