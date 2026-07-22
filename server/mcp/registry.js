import path from "path";
import { fileURLToPath } from "url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.join(__dirname, "..", "..", "vendor", "mcp-legal-ar", "servers", "legal-mcp", "build");

// Los 9 conectores públicos sin login (v1). Los que requieren HITL/credenciales
// del abogado (PJN, Portal PJN, MEV, JusCABA, SCBA, PJN Juris) quedan para fase 2.
export const SOURCES = [
  { id: "bora",         name: "Boletín Oficial (BORA)",        script: "bora.js",         desc: "Boletín Oficial de la República Argentina: avisos, normas, sociedades." },
  { id: "bopba",        name: "Boletín Oficial PBA (BOPBA)",   script: "bopba.js",        desc: "Boletín Oficial de la Provincia de Buenos Aires." },
  { id: "infoleg",      name: "InfoLeg",                        script: "infoleg.js",      desc: "Legislación nacional argentina: leyes, decretos, resoluciones." },
  { id: "juba",         name: "JUBA",                           script: "juba.js",         desc: "Jurisprudencia de la Suprema Corte y tribunales de la Provincia de Buenos Aires." },
  { id: "saij",         name: "SAIJ",                           script: "saij.js",         desc: "Sistema Argentino de Información Jurídica: doctrina, jurisprudencia y legislación." },
  { id: "csjn",         name: "CSJN",                           script: "csjn.js",         desc: "Fallos y sentencias de la Corte Suprema de Justicia de la Nación." },
  { id: "tfn",          name: "Trib. Fiscal (TFN)",             script: "tfn.js",          desc: "Jurisprudencia del Tribunal Fiscal de la Nación." },
  { id: "ptn",          name: "PTN",                            script: "ptn.js",          desc: "Dictámenes de la Procuración del Tesoro de la Nación." },
  { id: "normativapba", name: "Normativa PBA",                  script: "normativapba.js", desc: "Normativa de la Provincia de Buenos Aires." },
];

const TOOL_TIMEOUT_MS = Number(process.env.MCP_TOOL_TIMEOUT_MS || 90_000);
const START_TIMEOUT_MS = Number(process.env.MCP_START_TIMEOUT_MS || 25_000);

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: timeout tras ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// estado por fuente: { client, tools, status: 'ok'|'starting'|'error', error }
const pool = new Map();

// Máximo de tools por request que soporta el proveedor más restrictivo detrás
// de OpenRouter (OpenAI: 128). Por eso NO exponemos una función por cada acción
// de cada conector (9 fuentes × ~15 acciones ≈ 130+, ya supera el límite) — en
// cambio exponemos una tool "despachadora" por fuente, y el propio dispatcher
// documenta en su descripción qué acciones puede tomar y con qué parámetros.
function paramsSummary(inputSchema) {
  const props = inputSchema?.properties || {};
  const required = new Set(inputSchema?.required || []);
  const parts = Object.entries(props).map(([key, spec]) => {
    const type = spec.enum ? "enum" : spec.type || "any";
    const opt = required.has(key) ? "" : "?";
    const enumHint = spec.enum ? ` (${spec.enum.slice(0, 6).join("|")}${spec.enum.length > 6 ? ",…" : ""})` : "";
    const desc = spec.description ? ` — ${spec.description}` : "";
    return `${key}${opt}:${type}${enumHint}${desc}`;
  });
  return parts.join(", ") || "sin parámetros";
}

function dispatcherDescription(src, tools) {
  const lines = tools.map((t) => `- ${t.name}(${paramsSummary(t.inputSchema)}): ${t.description || ""}`);
  const header = `${src.desc} Elegí una acción de la lista y pasá sus parámetros en "input".\n\nAcciones disponibles:\n`;
  const full = header + lines.join("\n");
  return full.length > 6000 ? full.slice(0, 6000) + "\n[…lista truncada]" : full;
}

async function startSource(src) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(BUILD, src.script)],
    cwd: BUILD,
    env: { ...process.env },
    stderr: "ignore",
  });
  const client = new Client({ name: "legalar-hub", version: "0.1.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return { client, tools };
}

export async function initSources(log = console) {
  await Promise.allSettled(
    SOURCES.map(async (src) => {
      pool.set(src.id, { status: "starting" });
      try {
        const { client, tools } = await withTimeout(startSource(src), START_TIMEOUT_MS, src.id);
        pool.set(src.id, { client, tools, status: "ok" });
        log.info?.(`[mcp] ${src.id}: ${tools.length} tools`);
      } catch (err) {
        pool.set(src.id, { status: "error", error: String(err?.message || err) });
        log.warn?.(`[mcp] ${src.id} failed to start: ${err?.message || err}`);
      }
    })
  );
}

export function sourcesStatus() {
  return SOURCES.map((s) => {
    const st = pool.get(s.id) || { status: "starting" };
    return {
      id: s.id,
      name: s.name,
      description: s.desc,
      status: st.status,
      tools: (st.tools || []).map((t) => t.name),
      error: st.error || null,
    };
  });
}

// Una tool despachadora por fuente (formato function-calling estilo OpenAI,
// compatible con todos los modelos servidos por OpenRouter). El nombre de la
// tool ES el id de la fuente; el modelo elige la acción interna vía "action".
export function toolDefinitions() {
  const out = [];
  for (const src of SOURCES) {
    const st = pool.get(src.id);
    if (st?.status !== "ok" || !st.tools.length) continue;
    out.push({
      type: "function",
      function: {
        name: src.id,
        description: dispatcherDescription(src, st.tools),
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: st.tools.map((t) => t.name), description: "Acción a ejecutar en esta fuente." },
            input: { type: "object", description: "Parámetros de la acción elegida, según lo documentado en la descripción de la tool." },
          },
          required: ["action"],
        },
      },
    });
  }
  return out;
}

export async function callTool(sourceId, args) {
  const st = pool.get(sourceId);
  if (st?.status !== "ok") throw new Error(`La fuente ${sourceId} no está disponible en este momento.`);
  const action = args?.action;
  if (!action || !st.tools.some((t) => t.name === action)) {
    throw new Error(`Acción desconocida "${action}" para la fuente ${sourceId}.`);
  }
  const result = await st.client.callTool(
    { name: action, arguments: args?.input || {} },
    undefined,
    { timeout: TOOL_TIMEOUT_MS }
  );
  const text = (result.content || [])
    .map((c) => (c.type === "text" ? c.text : `[contenido ${c.type} omitido]`))
    .join("\n");
  return { text: text || "(sin resultados)", isError: Boolean(result.isError) };
}
