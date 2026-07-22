/* LegalAR SPA — vanilla JS, hash routing */
(() => {
  if (typeof marked !== "undefined") {
    // Los links de citas (BORA, InfoLeg, etc.) deben abrir en pestaña nueva.
    const renderer = new marked.Renderer();
    renderer.link = ({ href, title, text }) =>
      `<a href="${href}" target="_blank" rel="noopener noreferrer"${title ? ` title="${title}"` : ""}>${text}</a>`;
    marked.setOptions({ renderer, breaks: true });
  }

  const app = document.getElementById("app");
  let state = {
    token: localStorage.getItem("legalar_token"),
    me: null,
    conversations: [],
    currentConv: null,
    messages: [], // [{role, text, tools:[]}] solo para render
    streaming: false,
  };

  // ---------- API ----------
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: {
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
        ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
        ...(opts.headers || {}),
      },
    });
    if (res.status === 401 && state.token) return logout();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  function logout() {
    localStorage.removeItem("legalar_token");
    state = { token: null, me: null, conversations: [], currentConv: null, messages: [], streaming: false };
    location.hash = "#/login";
    render();
  }

  // ---------- Router ----------
  window.addEventListener("hashchange", render);

  function route() {
    const h = location.hash || "#/chat";
    if (h.startsWith("#/oauth")) return "oauth"; // Google deshabilitado — código dormido, ver abajo
    if (h.startsWith("#/registro")) return "registro";
    if (h.startsWith("#/forgot-password")) return "forgot-password";
    if (h.startsWith("#/reset-password")) return "reset-password";
    if (!state.token) return "login";
    if (h.startsWith("#/fuentes")) return "fuentes";
    if (h.startsWith("#/cuenta")) return "cuenta";
    return "chat";
  }

  async function render() {
    const r = route();
    if (r === "oauth") return handleOAuthCallback();
    if (r === "registro") return renderRegister();
    if (r === "forgot-password") return renderForgotPassword();
    if (r === "reset-password") return renderResetPassword();
    if (state.token && !state.me) {
      try { state.me = await api("/api/me"); } catch { /* handled by 401 */ }
    }
    if (r === "login") return renderLogin();
    renderShell(r);
    if (r === "chat") await renderChat();
    if (r === "fuentes") await renderFuentes();
    if (r === "cuenta") await renderCuenta();
  }

  // Login con Google está deshabilitado (ver GOOGLE_OAUTH_ENABLED en el server),
  // pero el código queda andando por si se reactiva — no hay ningún link que
  // lleve acá mientras tanto, así que esta ruta no se usa en la práctica.
  function handleOAuthCallback() {
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const token = params.get("token");
    const error = params.get("error");
    if (token) {
      state.token = token;
      localStorage.setItem("legalar_token", token);
      state.me = null;
      history.replaceState(null, "", location.pathname + "#/chat");
      location.hash = "#/chat";
      render();
      return;
    }
    history.replaceState(null, "", location.pathname + "#/login");
    location.hash = `#/login${error ? `?error=${error}` : ""}`;
    render();
  }

  // ---------- Auth ----------
  // Google sigue soportado en el backend detrás de una flag (GOOGLE_OAUTH_ENABLED)
  // pero está apagado por defecto — por eso este botón no se muestra nunca hoy.
  let googleEnabled = false;
  api("/api/auth/status").then((s) => { googleEnabled = Boolean(s.googleEnabled); }).catch(() => {});

  function googleButtonHtml(app) {
    if (!googleEnabled) return "";
    return `<a class="btn-google" href="/api/auth/google/start?app=${app}" style="margin-top:14px">
      <svg width="18" height="18" viewBox="0 0 18 18"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.9c1.7-1.57 2.7-3.88 2.7-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.9-2.26c-.8.54-1.84.86-3.06.86-2.36 0-4.35-1.59-5.07-3.73H.9v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.93 10.69A5.4 5.4 0 0 1 3.65 9c0-.59.1-1.16.28-1.69V4.98H.9A9 9 0 0 0 0 9c0 1.45.35 2.83.9 4.02l3.03-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.51.46 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .9 4.98l3.03 2.33C4.65 5.17 6.64 3.58 9 3.58z"/></svg>
      Continuar con Google
    </a>`;
  }

  function handleAuthSuccess(data) {
    state.token = data.token;
    localStorage.setItem("legalar_token", data.token);
    state.me = null;
    location.hash = "#/chat";
    render();
  }

  function renderLogin() {
    app.innerHTML = `
      <div class="auth-wrap"><div class="auth-card">
        <div class="logo">Legal<span class="gold">AR</span></div>
        <div class="tagline">Fuentes jurídicas argentinas oficiales, consultadas con IA.</div>
        <form id="auth-form">
          <div class="field"><label>Email</label><input name="email" type="email" required /></div>
          <div class="field"><label>Contraseña</label><input name="password" type="password" required /></div>
          <button class="btn-primary" type="submit">Ingresar</button>
          <div class="form-error" id="auth-error"></div>
        </form>
        <div class="auth-switch"><a href="#/forgot-password">¿Olvidaste tu contraseña?</a></div>
        <div class="auth-switch">¿No tenés cuenta? <a href="#/registro">Probala gratis 14 días</a></div>
        ${googleButtonHtml("user")}
      </div></div>`;
    document.getElementById("auth-form").onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      const body = Object.fromEntries(new FormData(e.target).entries());
      try {
        handleAuthSuccess(await api("/api/auth/login", { method: "POST", body: JSON.stringify(body) }));
      } catch (err) {
        document.getElementById("auth-error").textContent = err.message;
        btn.disabled = false;
      }
    };
  }

  function renderRegister() {
    app.innerHTML = `
      <div class="auth-wrap"><div class="auth-card">
        <div class="logo">Legal<span class="gold">AR</span></div>
        <div class="tagline">Fuentes jurídicas argentinas oficiales, consultadas con IA.</div>
        <form id="auth-form">
          <div class="field"><label>Nombre completo</label><input name="fullName" required /></div>
          <div class="field"><label>Nombre del estudio (opcional)</label><input name="firmName" /></div>
          <div class="field"><label>Email</label><input name="email" type="email" required /></div>
          <div class="field"><label>Contraseña</label><input name="password" type="password" required minlength="8" /></div>
          <p style="font-size:12.5px;color:var(--text-dim);margin:-6px 0 10px">Mínimo 8 caracteres, con al menos una letra y un número.</p>
          <button class="btn-primary" type="submit">Crear cuenta — 14 días gratis</button>
          <div class="form-error" id="auth-error"></div>
        </form>
        <div class="auth-switch">¿Ya tenés cuenta? <a href="#/login">Ingresá</a></div>
        ${googleButtonHtml("user")}
      </div></div>`;
    document.getElementById("auth-form").onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      const body = Object.fromEntries(new FormData(e.target).entries());
      try {
        handleAuthSuccess(await api("/api/auth/register", { method: "POST", body: JSON.stringify(body) }));
      } catch (err) {
        document.getElementById("auth-error").textContent = err.message;
        btn.disabled = false;
      }
    };
  }

  function renderForgotPassword() {
    app.innerHTML = `
      <div class="auth-wrap"><div class="auth-card">
        <div class="logo">Legal<span class="gold">AR</span></div>
        <div class="tagline">Recuperar contraseña</div>
        <form id="forgot-form">
          <div class="field"><label>Email</label><input name="email" type="email" required /></div>
          <button class="btn-primary" type="submit">Enviar instrucciones</button>
          <div class="form-error" id="forgot-msg"></div>
        </form>
        <div class="auth-switch"><a href="#/login">Volver a ingresar</a></div>
      </div></div>`;
    document.getElementById("forgot-form").onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      const msg = document.getElementById("forgot-msg");
      try {
        const { message } = await api("/api/auth/forgot-password", {
          method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())),
        });
        msg.style.color = "var(--ok)";
        msg.textContent = message;
      } catch (err) {
        msg.style.color = "var(--err)";
        msg.textContent = err.message;
        btn.disabled = false;
      }
    };
  }

  function renderResetPassword() {
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const token = params.get("token") || "";
    app.innerHTML = `
      <div class="auth-wrap"><div class="auth-card">
        <div class="logo">Legal<span class="gold">AR</span></div>
        <div class="tagline">Crear nueva contraseña</div>
        ${!token ? `<div class="notice err">Falta el link completo. Pedí uno nuevo desde "¿Olvidaste tu contraseña?".</div>` : `
        <form id="reset-form">
          <div class="field"><label>Contraseña nueva</label><input name="newPassword" type="password" required minlength="8" /></div>
          <p style="font-size:12.5px;color:var(--text-dim);margin:-6px 0 10px">Mínimo 8 caracteres, con al menos una letra y un número.</p>
          <button class="btn-primary" type="submit">Guardar contraseña</button>
          <div class="form-error" id="reset-msg"></div>
        </form>`}
        <div class="auth-switch"><a href="#/login">Volver a ingresar</a></div>
      </div></div>`;
    const form = document.getElementById("reset-form");
    if (!form) return;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      const msg = document.getElementById("reset-msg");
      try {
        const newPassword = new FormData(e.target).get("newPassword");
        await api("/api/auth/reset-password", { method: "POST", body: JSON.stringify({ token, newPassword }) });
        msg.style.color = "var(--ok)";
        msg.textContent = "Contraseña actualizada. Ya podés ingresar.";
        setTimeout(() => { location.hash = "#/login"; }, 1200);
      } catch (err) {
        msg.style.color = "var(--err)";
        msg.textContent = err.message;
        btn.disabled = false;
      }
    };
  }

  // ---------- Shell ----------
  function renderShell(active) {
    const ent = state.me?.entitlement || {};
    const badge = ent.reason === "active"
      ? `<span class="badge active">Plan Pro</span>`
      : ent.ok
        ? `<span class="badge trial">Prueba: ${ent.daysLeft} días restantes</span>`
        : `<span class="badge expired">Suscripción inactiva</span>`;
    app.innerHTML = `
      <div class="topbar">
        <div class="logo">Legal<span class="gold">AR</span></div>
        <nav class="nav">
          <a href="#/chat" class="${active === "chat" ? "active" : ""}">Consultas</a>
          <a href="#/fuentes" class="${active === "fuentes" ? "active" : ""}">Fuentes</a>
          <a href="#/cuenta" class="${active === "cuenta" ? "active" : ""}">Cuenta</a>
        </nav>
        <div class="spacer"></div>
        ${badge}
        <button class="btn-ghost" id="logout">Salir</button>
      </div>
      <div class="main" id="main"></div>`;
    document.getElementById("logout").onclick = logout;
  }

  // ---------- Chat ----------
  async function renderChat() {
    const main = document.getElementById("main");
    main.innerHTML = `
      <aside class="sidebar">
        <button class="new-chat" id="new-chat">＋ Nueva consulta</button>
        <div class="conv-list" id="conv-list"></div>
      </aside>
      <section class="chat-panel">
        <div class="chat-scroll" id="chat-scroll"><div class="chat-inner" id="chat-inner"></div></div>
        <div class="composer">
          <div class="composer-inner">
            <textarea id="composer-input" rows="1" placeholder="Escribí tu consulta jurídica…"></textarea>
            <button class="send" id="send-btn">Enviar</button>
          </div>
          <div class="hint">LegalAR consulta fuentes oficiales en vivo. La información es orientativa: verificá siempre el texto oficial.</div>
        </div>
      </section>`;
    document.getElementById("new-chat").onclick = () => { state.currentConv = null; state.messages = []; drawMessages(); drawConvList(); };
    const input = document.getElementById("composer-input");
    const sendBtn = document.getElementById("send-btn");
    const doSend = () => { if (!state.streaming && input.value.trim()) { sendMessage(input.value.trim()); input.value = ""; autoGrow(); } };
    sendBtn.onclick = doSend;
    input.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); doSend(); } };
    const autoGrow = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 160) + "px"; };
    input.oninput = autoGrow;

    await loadConversations();
    drawMessages();
  }

  async function loadConversations() {
    try {
      const data = await api("/api/conversations");
      state.conversations = data.conversations;
      drawConvList();
    } catch {}
  }

  function drawConvList() {
    const el = document.getElementById("conv-list");
    if (!el) return;
    el.innerHTML = state.conversations.map((c) => `
      <div class="conv-item ${state.currentConv === c.id ? "active" : ""}" data-id="${c.id}">
        <span>${escapeHtml(c.title)}</span><button class="del" data-del="${c.id}" title="Eliminar">✕</button>
      </div>`).join("");
    el.querySelectorAll(".conv-item").forEach((item) => {
      item.onclick = (e) => {
        if (e.target.dataset.del) return deleteConv(Number(e.target.dataset.del));
        openConversation(Number(item.dataset.id));
      };
    });
  }

  async function deleteConv(id) {
    if (!confirm("¿Eliminar esta conversación? No se puede deshacer.")) return;
    try {
      await api(`/api/conversations/${id}`, { method: "DELETE" });
    } catch (err) {
      alert(`No se pudo eliminar la conversación: ${err.message}`);
      return;
    }
    if (state.currentConv === id) { state.currentConv = null; state.messages = []; drawMessages(); }
    loadConversations();
  }

  async function openConversation(id) {
    const data = await api(`/api/conversations/${id}`);
    state.currentConv = id;
    state.messages = [];
    for (const m of data.messages) {
      // m.content es el mensaje completo estilo OpenAI: {role, content, tool_calls?, tool_call_id?}.
      // Solo mostramos texto final de usuario/asistente; los pasos intermedios de
      // herramientas (role "tool" o asistente sin content) ya se vieron en vivo al enviarse.
      if (m.role !== "user" && m.role !== "assistant") continue;
      const text = m.content?.content;
      if (typeof text === "string" && text.trim()) {
        state.messages.push({ role: m.role, text, tools: [] });
      }
    }
    drawConvList();
    drawMessages();
  }

  function drawMessages() {
    const inner = document.getElementById("chat-inner");
    if (!inner) return;
    if (!state.messages.length) {
      inner.innerHTML = `
        <div class="chat-empty">
          <h2>¿En qué te ayudo hoy?</h2>
          <p>Consulto BORA, InfoLeg, SAIJ, CSJN, JUBA y más fuentes oficiales en vivo.</p>
          <div class="suggestions">
            <button class="suggestion">¿Qué se publicó hoy en el Boletín Oficial sobre impuestos?</button>
            <button class="suggestion">Buscá jurisprudencia de la CSJN sobre despido discriminatorio</button>
            <button class="suggestion">¿Cuál es el texto vigente del art. 245 de la LCT?</button>
            <button class="suggestion">Dictámenes de la PTN sobre contratación directa</button>
          </div>
        </div>`;
      inner.querySelectorAll(".suggestion").forEach((b) => (b.onclick = () => sendMessage(b.textContent)));
      return;
    }
    inner.innerHTML = state.messages.map((m) => {
      const tools = (m.tools || []).map((t) =>
        `<div class="tool-chip ${t.status}"><span class="dot"></span>Consultando ${escapeHtml(t.source)}${t.status === "done" ? " ✓" : t.status === "error" ? " — sin resultados" : "…"}</div>`
      ).join("");
      return `<div class="msg ${m.role}">${m.role === "user"
        ? `<div class="bubble">${escapeHtml(m.text)}</div>`
        : `<div class="bubble">${tools}${tools ? "<br/>" : ""}<div class="markdown">${renderMarkdown(m.text)}</div></div>`}</div>`;
    }).join("");
    scrollBottom();
  }

  // El texto del asistente llega en Markdown (títulos, listas, negritas, links).
  // marked.parse() lo convierte a HTML; DOMPurify lo sanitiza antes de insertarlo,
  // porque ese texto puede incluir contenido de fuentes scrapeadas de terceros.
  function renderMarkdown(text) {
    if (!text) return "";
    if (typeof marked === "undefined" || typeof DOMPurify === "undefined") return escapeHtml(text);
    const html = marked.parse(text, { breaks: true });
    return DOMPurify.sanitize(html, { ADD_ATTR: ["target"] });
  }

  function scrollBottom() {
    const sc = document.getElementById("chat-scroll");
    if (sc) sc.scrollTop = sc.scrollHeight;
  }

  async function sendMessage(text) {
    if (state.streaming) return;
    state.streaming = true;
    state.messages.push({ role: "user", text, tools: [] });
    const assistantMsg = { role: "assistant", text: "", tools: [] };
    state.messages.push(assistantMsg);
    drawMessages();
    document.getElementById("send-btn").disabled = true;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
        body: JSON.stringify({ conversationId: state.currentConv, message: text }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop();
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6));
          handleEvent(ev, assistantMsg);
        }
      }
    } catch (err) {
      assistantMsg.text = assistantMsg.text || `⚠️ ${err.message}`;
      drawMessages();
    }
    state.streaming = false;
    const btn = document.getElementById("send-btn");
    if (btn) btn.disabled = false;
    loadConversations();
  }

  function handleEvent(ev, assistantMsg) {
    switch (ev.type) {
      case "conversation":
        state.currentConv = ev.conversationId;
        break;
      case "text":
        assistantMsg.text += ev.text;
        drawMessages();
        break;
      case "tool_start":
        assistantMsg.tools.push({ source: ev.source, status: "running" });
        drawMessages();
        break;
      case "tool_end": {
        const t = [...assistantMsg.tools].reverse().find((t) => t.source === ev.source && t.status === "running");
        if (t) t.status = ev.isError ? "error" : "done";
        drawMessages();
        break;
      }
      case "error":
        assistantMsg.text += (assistantMsg.text ? "\n\n" : "") + `⚠️ ${ev.message}`;
        drawMessages();
        break;
      case "done":
        break;
    }
  }

  // ---------- Fuentes ----------
  async function renderFuentes() {
    const main = document.getElementById("main");
    main.innerHTML = `<div class="page"><div class="page-inner">
      <h1>Fuentes conectadas</h1>
      <div class="sub">Fuentes jurídicas oficiales consultadas en vivo por el asistente.</div>
      <div class="grid" id="sources-grid">Cargando…</div>
    </div></div>`;
    try {
      const { sources } = await api("/api/sources");
      document.getElementById("sources-grid").innerHTML = sources.map((s) => `
        <div class="card">
          <h3><span class="status-dot ${s.status}"></span>${escapeHtml(s.name)}</h3>
          <p>${escapeHtml(s.description)}</p>
          <div class="tools-count">${s.status === "ok" ? `${s.tools.length} herramientas activas` : s.status === "error" ? "No disponible" : "Iniciando…"}</div>
        </div>`).join("");
    } catch (err) {
      document.getElementById("sources-grid").textContent = err.message;
    }
  }

  // ---------- Cuenta ----------
  async function renderCuenta() {
    const main = document.getElementById("main");
    try { state.me = await api("/api/me"); } catch {}
    const { user, tenant, entitlement: ent, usage } = state.me;
    const expired = !ent.ok;
    main.innerHTML = `<div class="page"><div class="page-inner">
      <h1>Cuenta y suscripción</h1>
      <div class="sub">${escapeHtml(tenant.name)}</div>
      ${expired ? `<div class="notice err">Tu período de prueba terminó. Activá la suscripción para seguir usando LegalAR.</div>`
        : ent.reason === "trial" ? `<div class="notice">Estás en período de prueba: quedan ${ent.daysLeft} días. Activá tu suscripción para no perder acceso.</div>` : ""}
      <div class="card">
        <div class="account-row"><span class="k">Usuario</span><span>${escapeHtml(user.fullName)} (${escapeHtml(user.email)})</span></div>
        <div class="account-row"><span class="k">Plan</span><span>${tenant.plan === "pro" ? "Pro — mensual" : "Prueba gratuita"}</span></div>
        <div class="account-row"><span class="k">Estado</span><span>${escapeHtml(tenant.subscriptionStatus)}</span></div>
        <div class="account-row" style="border:none"><span class="k">Consultas este mes</span><span>${usage.unlimited ? `${usage.used} (sin límite)` : `${usage.used} / ${usage.limit}`}</span></div>
      </div>
      <div class="stat-grid">
        <div class="stat"><div class="v">${usage.used}</div><div class="k">Consultas del mes</div></div>
        <div class="stat"><div class="v">${usage.toolCalls}</div><div class="k">Búsquedas en fuentes</div></div>
        <div class="stat"><div class="v">${fmt(usage.tokens.input + usage.tokens.output)}</div><div class="k">Tokens procesados</div></div>
      </div>
      ${ent.reason !== "active" ? `<button class="btn-primary" id="subscribe" style="max-width:340px">Activar suscripción mensual</button>
      <div class="form-error" id="sub-msg"></div>` : `<p style="color:var(--text-dim);font-size:14px">Tu suscripción está activa. Gestionala desde tu cuenta de Mercado Pago.</p>`}

      <div class="section-title" style="margin-top:32px">Cambiar contraseña</div>
      <form class="card" id="change-pw-form" style="max-width:400px;display:flex;flex-direction:column;gap:12px">
        <div class="field" style="margin:0"><label>Contraseña actual</label><input name="currentPassword" type="password" required /></div>
        <div class="field" style="margin:0"><label>Contraseña nueva</label><input name="newPassword" type="password" required minlength="8" /></div>
        <button class="btn-primary" type="submit" style="margin:0">Actualizar contraseña</button>
        <div class="form-error" id="pw-msg" style="margin:0"></div>
      </form>
    </div></div>`;
    const btn = document.getElementById("subscribe");
    if (btn) btn.onclick = async () => {
      btn.disabled = true;
      try {
        const r = await api("/api/billing/subscribe", { method: "POST" });
        if (r.init_point) location.href = r.init_point;
        else { document.getElementById("sub-msg").style.color = "var(--ok)"; document.getElementById("sub-msg").textContent = r.message || "Suscripción activada."; state.me = null; setTimeout(render, 1200); }
      } catch (err) {
        document.getElementById("sub-msg").textContent = err.message;
        btn.disabled = false;
      }
    };
    document.getElementById("change-pw-form").onsubmit = async (e) => {
      e.preventDefault();
      const btn2 = e.target.querySelector("button");
      btn2.disabled = true;
      const msg = document.getElementById("pw-msg");
      try {
        await api("/api/auth/change-password", {
          method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())),
        });
        msg.style.color = "var(--ok)";
        msg.textContent = "Contraseña actualizada.";
        e.target.reset();
      } catch (err) {
        msg.style.color = "var(--err)";
        msg.textContent = err.message;
      }
      btn2.disabled = false;
    };
  }

  // ---------- utils ----------
  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function fmt(n) { return n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n); }

  render();
})();
