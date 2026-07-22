import { q } from "./db.js";
import { toolDefinitions, callTool, SOURCES } from "./mcp/registry.js";
import { streamChatCompletion, OpenRouterError, getDefaultModel } from "./openrouter.js";

const MAX_LOOP = 12;
const MAX_TOOL_RESULT_CHARS = 30_000;

const SYSTEM_PROMPT = `Sos el asistente jurídico de LegalAR, una plataforma para abogados de Argentina.

Tenés acceso a herramientas que consultan en vivo fuentes jurídicas oficiales argentinas:
${SOURCES.map((s) => `- ${s.name}: ${s.desc}`).join("\n")}

Reglas de trabajo:
- Cuando la consulta requiera normas, jurisprudencia, boletines o dictámenes, usá las herramientas antes de responder de memoria. Si el dato depende de información actual o verificable (vigencia de una norma, texto exacto, fecha de publicación, carátula de un fallo), consultá la fuente correspondiente — no respondas de memoria.
- Citá siempre la fuente de cada dato: nombre de la fuente, identificador (número de norma, ID de InfoLeg/SAIJ, carátula del fallo) y fecha cuando esté disponible.
- Si una herramienta falla o no devuelve resultados, decilo explícitamente y ofrecé alternativas; nunca inventes resultados de búsqueda.
- Respondé en español rioplatense profesional. Usá terminología jurídica argentina correcta.
- Tu usuario es abogado/a: podés asumir conocimiento técnico, pero sé claro y estructurado.
- Aclará cuando corresponda que la información es orientativa y que el texto oficial publicado prevalece.
- No des asesoramiento sobre cómo evadir la ley ni redactes contenido para fines ilícitos.`;

function sse(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

export async function handleChat({ tenant, user, body, res, log }) {
  res.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (ev) => sse(res.raw, ev);

  let conversationId = body.conversationId || null;
  const userText = String(body.message || "").trim();
  if (!userText) {
    send({ type: "error", message: "Mensaje vacío." });
    return res.raw.end();
  }

  let history = [];
  if (conversationId) {
    const conv = q.getConversation.get(conversationId, tenant.id);
    if (!conv) {
      send({ type: "error", message: "Conversación inexistente." });
      return res.raw.end();
    }
    history = q.listMessages.all(conversationId).map((m) => JSON.parse(m.content));
  } else {
    const info = q.createConversation.run(tenant.id, user.id, userText.slice(0, 80));
    conversationId = info.lastInsertRowid;
  }
  send({ type: "conversation", conversationId });

  const userMsg = { role: "user", content: userText };
  const messages = [{ role: "system", content: SYSTEM_PROMPT }, ...history, userMsg];
  q.addMessage.run(conversationId, "user", JSON.stringify(userMsg));

  // El modelo lo elige el admin de la plataforma (/admin → Modelo de IA);
  // los tenants ya no pueden elegir el suyo.
  const model = getDefaultModel();
  const tools = toolDefinitions();
  const totalUsage = { input: 0, output: 0, toolCalls: 0 };

  try {
    for (let i = 0; i < MAX_LOOP; i++) {
      let assistantContent = "";
      // acumulador de tool_calls por índice de stream: { id, name, args }
      const pendingCalls = new Map();
      let finishReason = null;

      for await (const chunk of streamChatCompletion({ model, messages, tools })) {
        if (chunk.usage) {
          totalUsage.input += chunk.usage.prompt_tokens || 0;
          totalUsage.output += chunk.usage.completion_tokens || 0;
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;

        const delta = choice.delta || {};
        if (delta.content) {
          assistantContent += delta.content;
          send({ type: "text", text: delta.content });
        }
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!pendingCalls.has(idx)) pendingCalls.set(idx, { id: "", name: "", args: "" });
            const entry = pendingCalls.get(idx);
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name) entry.name += tc.function.name;
            if (tc.function?.arguments) entry.args += tc.function.arguments;
          }
        }
      }

      const toolCalls = [...pendingCalls.values()].filter((c) => c.name);

      if (toolCalls.length === 0) {
        const assistantMsg = { role: "assistant", content: assistantContent };
        messages.push(assistantMsg);
        q.addMessage.run(conversationId, "assistant", JSON.stringify(assistantMsg));
        break;
      }

      const assistantMsg = {
        role: "assistant",
        content: assistantContent || null,
        tool_calls: toolCalls.map((c) => ({
          id: c.id || `call_${Math.random().toString(36).slice(2, 10)}`,
          type: "function",
          function: { name: c.name, arguments: c.args || "{}" },
        })),
      };
      messages.push(assistantMsg);
      q.addMessage.run(conversationId, "assistant", JSON.stringify(assistantMsg));

      for (const tc of assistantMsg.tool_calls) {
        totalUsage.toolCalls++;
        // El nombre de la function ES el id de la fuente (una tool despachadora
        // por fuente); los args traen {action, input} — ver mcp/registry.js.
        const sourceId = tc.function.name;
        let args = {};
        try { args = JSON.parse(tc.function.arguments || "{}"); } catch { /* argumentos inválidos del modelo */ }
        // Algunos modelos (p. ej. Qwen) no anidan los parámetros bajo "input" como
        // pide el schema, y en cambio los ponen sueltos junto a "action". Si pasa
        // eso, tratamos el resto de las claves como si fueran el objeto "input".
        if (args.input === undefined) {
          const { action, ...rest } = args;
          if (Object.keys(rest).length) args = { action, input: rest };
        }
        send({ type: "tool_start", tool: `${sourceId}.${args.action || "?"}`, source: sourceId, input: args.input });

        let resultText, isError = false;
        try {
          const r = await callTool(sourceId, args);
          resultText = r.text;
          isError = r.isError;
        } catch (err) {
          resultText = `Error al consultar la fuente: ${err?.message || err}`;
          isError = true;
        }
        if (resultText.length > MAX_TOOL_RESULT_CHARS) {
          resultText = resultText.slice(0, MAX_TOOL_RESULT_CHARS) + `\n\n[Resultado truncado a ${MAX_TOOL_RESULT_CHARS} caracteres]`;
        }
        send({ type: "tool_end", tool: `${sourceId}.${args.action || "?"}`, source: sourceId, isError, chars: resultText.length });

        const toolMsg = { role: "tool", tool_call_id: tc.id, content: resultText };
        messages.push(toolMsg);
        q.addMessage.run(conversationId, "tool", JSON.stringify(toolMsg));
      }

      if (finishReason === "length") {
        send({ type: "error", message: "La respuesta se cortó por límite de longitud del modelo." });
        break;
      }
      // finishReason === "tool_calls" (o ninguno aún): seguimos el loop
    }

    q.touchConversation.run(userText.slice(0, 80), conversationId);
    q.logUsage.run(tenant.id, user.id, conversationId, totalUsage.input, totalUsage.output, 0, totalUsage.toolCalls);
    send({ type: "done", conversationId, usage: totalUsage, model });
  } catch (err) {
    log?.error?.(err, "chat error");
    let message = "Ocurrió un error procesando la consulta.";
    if (err instanceof OpenRouterError) {
      if (err.status === 401) message = "La API key de OpenRouter no es válida o no está configurada (OPENROUTER_API_KEY).";
      else if (err.status === 402) message = "No hay crédito suficiente en la cuenta de OpenRouter.";
      else if (err.status === 429) message = "El modelo elegido está saturado en este momento. Probá con otro o reintentá en unos segundos.";
      else message = `Error del proveedor de IA (${err.status || "?"}): ${err.message}`;
    }
    send({ type: "error", message });
  }
  res.raw.end();
}
