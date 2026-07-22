/* LegalAR — Admin dashboard SPA. Token separado del tenant-facing app
   (legalar_admin_token) para poder estar logueado en ambos a la vez. */
(() => {
  const app = document.getElementById("app");
  let state = {
    token: localStorage.getItem("legalar_admin_token"),
    admin: null,
    whitelist: null,
    models: null,
    modelsConfigured: true,
    defaultModel: null,
    tenants: null,
  };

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
    localStorage.removeItem("legalar_admin_token");
    state = { token: null, admin: null, whitelist: null, models: null, modelsConfigured: true, defaultModel: null, tenants: null };
    location.hash = "#/login";
    render();
  }

  window.addEventListener("hashchange", render);

  function route() {
    const h = location.hash || "#/whitelist";
    if (h.startsWith("#/oauth")) return "oauth"; // Google deshabilitado — código dormido
    if (h.startsWith("#/forgot-password")) return "forgot-password";
    if (h.startsWith("#/reset-password")) return "reset-password";
    if (!state.token) return "login";
    if (h.startsWith("#/model")) return "model";
    if (h.startsWith("#/tenants")) return "tenants";
    if (h.startsWith("#/cuenta")) return "cuenta";
    return "whitelist";
  }

  async function render() {
    const r = route();
    if (r === "oauth") return handleOAuthCallback();
    if (r === "forgot-password") return renderForgotPassword();
    if (r === "reset-password") return renderResetPassword();
    if (state.token && !state.admin) {
      try { state.admin = (await api("/api/admin/me")).admin; } catch { /* handled by 401 */ }
    }
    if (r === "login") return renderLogin();
    renderShell(r);
    if (r === "whitelist") await renderWhitelist();
    if (r === "model") await renderModel();
    if (r === "tenants") await renderTenants();
    if (r === "cuenta") await renderCuenta();
  }

  // Login con Google está deshabilitado (GOOGLE_OAUTH_ENABLED en el server) —
  // este handler queda dormido, sin ningún link que lo dispare hoy.
  function handleOAuthCallback() {
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const token = params.get("token");
    const error = params.get("error");
    if (token) {
      state.token = token;
      localStorage.setItem("legalar_admin_token", token);
      state.admin = null;
      history.replaceState(null, "", location.pathname + "#/whitelist");
      location.hash = "#/whitelist";
      return render();
    }
    history.replaceState(null, "", location.pathname + "#/login");
    location.hash = `#/login${error ? `?error=${error}` : ""}`;
    render();
  }

  let googleEnabled = false;
  api("/api/auth/status").then((s) => { googleEnabled = Boolean(s.googleEnabled); }).catch(() => {});

  function googleButtonHtml() {
    if (!googleEnabled) return "";
    return `<a class="btn-google" href="/api/auth/google/start?app=admin" style="margin-top:14px">
      <svg width="18" height="18" viewBox="0 0 18 18"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.9c1.7-1.57 2.7-3.88 2.7-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.9-2.26c-.8.54-1.84.86-3.06.86-2.36 0-4.35-1.59-5.07-3.73H.9v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.93 10.69A5.4 5.4 0 0 1 3.65 9c0-.59.1-1.16.28-1.69V4.98H.9A9 9 0 0 0 0 9c0 1.45.35 2.83.9 4.02l3.03-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.51.46 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .9 4.98l3.03 2.33C4.65 5.17 6.64 3.58 9 3.58z"/></svg>
      Continuar con Google
    </a>`;
  }

  function renderLogin() {
    app.innerHTML = `
      <div class="auth-wrap"><div class="auth-card">
        <div class="logo">Legal<span class="gold">AR</span> <span style="color:var(--text-dim);font-size:15px">Admin</span></div>
        <div class="tagline">Panel de administración de la plataforma.</div>
        <form id="auth-form">
          <div class="field"><label>Email</label><input name="email" type="email" required /></div>
          <div class="field"><label>Contraseña</label><input name="password" type="password" required /></div>
          <button class="btn-primary" type="submit">Ingresar</button>
          <div class="form-error" id="auth-error"></div>
        </form>
        <div class="auth-switch"><a href="#/forgot-password">¿Olvidaste tu contraseña?</a></div>
        ${googleButtonHtml()}
      </div></div>`;
    document.getElementById("auth-form").onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      try {
        const data = await api("/api/admin/auth/login", {
          method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())),
        });
        state.token = data.token;
        localStorage.setItem("legalar_admin_token", data.token);
        state.admin = null;
        location.hash = "#/whitelist";
        render();
      } catch (err) {
        document.getElementById("auth-error").textContent = err.message;
        btn.disabled = false;
      }
    };
  }

  function renderForgotPassword() {
    app.innerHTML = `
      <div class="auth-wrap"><div class="auth-card">
        <div class="logo">Legal<span class="gold">AR</span> <span style="color:var(--text-dim);font-size:15px">Admin</span></div>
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
        const { message } = await api("/api/admin/auth/forgot-password", {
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
        <div class="logo">Legal<span class="gold">AR</span> <span style="color:var(--text-dim);font-size:15px">Admin</span></div>
        <div class="tagline">Crear nueva contraseña</div>
        ${!token ? `<div class="notice err">Falta el link completo. Pedí uno nuevo desde "¿Olvidaste tu contraseña?".</div>` : `
        <form id="reset-form">
          <div class="field"><label>Contraseña nueva</label><input name="newPassword" type="password" required minlength="8" /></div>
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
        // Mismo endpoint que usa el tenant-facing: el token ya sabe a qué cuenta pertenece.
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

  function renderShell(active) {
    app.innerHTML = `
      <div class="topbar">
        <div class="logo">Legal<span class="gold">AR</span> <span style="color:var(--text-dim);font-size:15px">Admin</span></div>
        <nav class="nav">
          <a href="#/whitelist" class="${active === "whitelist" ? "active" : ""}">Whitelist</a>
          <a href="#/model" class="${active === "model" ? "active" : ""}">Modelo de IA</a>
          <a href="#/tenants" class="${active === "tenants" ? "active" : ""}">Estudios</a>
          <a href="#/cuenta" class="${active === "cuenta" ? "active" : ""}">Mi cuenta</a>
        </nav>
        <div class="spacer"></div>
        <span class="badge">${escapeHtml(state.admin?.email || "")}</span>
        <button class="btn-ghost" id="logout">Salir</button>
      </div>
      <div class="main"><div class="page" id="page"><div class="page-inner" id="page-inner"></div></div></div>`;
    document.getElementById("logout").onclick = logout;
  }

  // ---------- Mi cuenta (cambiar contraseña) ----------
  async function renderCuenta() {
    const el = document.getElementById("page-inner");
    el.innerHTML = `
      <h1>Mi cuenta</h1>
      <div class="sub">${escapeHtml(state.admin?.email || "")}</div>
      <form class="card" id="change-pw-form" style="max-width:400px;display:flex;flex-direction:column;gap:12px">
        <div class="field" style="margin:0"><label>Contraseña actual</label><input name="currentPassword" type="password" required /></div>
        <div class="field" style="margin:0"><label>Contraseña nueva</label><input name="newPassword" type="password" required minlength="8" /></div>
        <button class="btn-primary" type="submit" style="margin:0">Actualizar contraseña</button>
        <div class="form-error" id="pw-msg" style="margin:0"></div>
      </form>`;
    document.getElementById("change-pw-form").onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      const msg = document.getElementById("pw-msg");
      try {
        await api("/api/admin/auth/change-password", {
          method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())),
        });
        msg.style.color = "var(--ok)";
        msg.textContent = "Contraseña actualizada.";
        e.target.reset();
      } catch (err) {
        msg.style.color = "var(--err)";
        msg.textContent = err.message;
      }
      btn.disabled = false;
    };
  }

  // ---------- Whitelist ----------
  async function renderWhitelist() {
    const el = document.getElementById("page-inner");
    el.innerHTML = "Cargando…";
    try {
      state.whitelist = await api("/api/admin/whitelist");
    } catch (err) {
      el.innerHTML = `<div class="notice err">${escapeHtml(err.message)}</div>`;
      return;
    }
    state.userTrialSortDir = state.userTrialSortDir || "asc";
    drawWhitelistTable();
  }

  function drawWhitelistTable() {
    const el = document.getElementById("page-inner");
    const { admins, users } = state.whitelist;
    const trialArrow = state.userTrialSortDir === "asc" ? "▲" : "▼";

    el.innerHTML = `
      <h1>Whitelist</h1>
      <div class="sub">Solo estos emails pueden entrar a LegalAR (con contraseña).</div>

      <div class="section-title">Administradores de plataforma</div>
      <form class="inline-form" id="form-admin">
        <input name="email" type="email" placeholder="email@estudio.com" required />
        <input name="fullName" placeholder="Nombre (opcional)" />
        <input name="password" type="password" placeholder="Contraseña inicial (opcional)" style="max-width:220px" />
        <button type="submit">Agregar admin</button>
      </form>
      <table class="admin-table">
        <thead><tr><th>Email</th><th>Nombre</th><th>Estado</th><th>Agregado por</th><th></th></tr></thead>
        <tbody>${admins.map((a) => `
          <tr>
            <td>${escapeHtml(a.email)}</td>
            <td>${escapeHtml(a.fullName || "—")}</td>
            <td><span class="pill ${a.activated ? "ok" : "warn"}">${a.activated ? "Con contraseña" : "Sin contraseña"}</span></td>
            <td>${escapeHtml(a.invitedBy || "—")}</td>
            <td>
              <button class="btn-small" data-setpw-admin="${a.id}">Editar contraseña</button>
              <button class="btn-small danger" data-del-admin="${a.id}">Quitar</button>
            </td>
          </tr>`).join("") || `<tr><td colspan="5" style="color:var(--text-dim)">Sin administradores.</td></tr>`}
        </tbody>
      </table>

      <div class="section-title">Usuarios (clientes)</div>
      <form class="inline-form" id="form-user">
        <input name="email" type="email" placeholder="email@estudio.com" required />
        <input name="fullName" placeholder="Nombre completo" required />
        <input name="firmName" placeholder="Nombre del estudio (opcional)" />
        <input name="password" type="password" placeholder="Contraseña inicial (opcional)" style="max-width:200px" />
        <input name="messageLimit" id="new-user-limit" type="number" min="1" placeholder="Límite mensual (500)" style="max-width:170px" />
        <label style="display:flex;align-items:center;gap:6px;font-size:13.5px;color:var(--text-dim);white-space:nowrap">
          <input type="checkbox" name="unlimited" id="new-user-unlimited" /> Tarifa plana
        </label>
        <button type="submit">Agregar cliente</button>
      </form>
      <table class="admin-table">
        <thead><tr><th>Email</th><th>Nombre</th><th>Estudio</th><th>Estado</th><th id="user-trial-sort" style="cursor:pointer">Prueba restante ${trialArrow}</th><th></th></tr></thead>
        <tbody>${users.map((u) => {
          const trial = trialRemaining({ plan: u.tenantPlan, trialEndsAt: u.trialEndsAt });
          return `
          <tr>
            <td>${escapeHtml(u.email)}</td>
            <td>${escapeHtml(u.fullName)}</td>
            <td>${escapeHtml(u.tenantName)}</td>
            <td>
              ${u.disabled ? `<span class="pill err">Deshabilitado</span>`
                : u.activated ? `<span class="pill ok">Con contraseña</span>` : `<span class="pill warn">Sin contraseña</span>`}
            </td>
            <td title="${escapeHtml(trial.tooltip)}">${trial.cls ? `<span class="pill ${trial.cls}">${trial.label}</span>` : trial.label}</td>
            <td>
              <button class="btn-small" data-setpw-user="${u.id}">Editar contraseña</button>
              ${u.disabled
                ? `<button class="btn-small" data-enable-user="${u.id}">Habilitar</button>`
                : `<button class="btn-small danger" data-disable-user="${u.id}">Deshabilitar</button>`}
              <button class="btn-small danger" data-del-user="${u.id}">Borrar</button>
            </td>
          </tr>`;
        }).join("") || `<tr><td colspan="6" style="color:var(--text-dim)">Sin clientes todavía.</td></tr>`}
        </tbody>
      </table>`;

    document.getElementById("user-trial-sort").onclick = () => {
      state.userTrialSortDir = state.userTrialSortDir === "asc" ? "desc" : "asc";
      const dir = state.userTrialSortDir === "asc" ? 1 : -1;
      state.whitelist.users = [...users].sort((a, b) => {
        const av = trialRemaining({ plan: a.tenantPlan, trialEndsAt: a.trialEndsAt }).sortValue;
        const bv = trialRemaining({ plan: b.tenantPlan, trialEndsAt: b.trialEndsAt }).sortValue;
        if (av === null && bv === null) return 0;
        if (av === null) return 1;
        if (bv === null) return -1;
        return (av - bv) * dir;
      });
      drawWhitelistTable();
    };

    const newUserUnlimited = document.getElementById("new-user-unlimited");
    const newUserLimit = document.getElementById("new-user-limit");
    newUserUnlimited.onchange = () => {
      newUserLimit.disabled = newUserUnlimited.checked;
      if (newUserUnlimited.checked) newUserLimit.value = "";
    };

    document.getElementById("form-admin").onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      try {
        await api("/api/admin/whitelist/admins", {
          method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())),
        });
        await renderWhitelist();
      } catch (err) { alert(err.message); btn.disabled = false; }
    };

    document.getElementById("form-user").onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      btn.disabled = true;
      try {
        await api("/api/admin/whitelist/users", {
          method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())),
        });
        await renderWhitelist();
      } catch (err) { alert(err.message); btn.disabled = false; }
    };

    el.querySelectorAll("[data-del-admin]").forEach((b) => (b.onclick = async () => {
      if (!confirm("¿Quitar a este administrador de la plataforma?")) return;
      try { await api(`/api/admin/whitelist/admins/${b.dataset.delAdmin}`, { method: "DELETE" }); await renderWhitelist(); }
      catch (err) { alert(err.message); }
    }));
    el.querySelectorAll("[data-disable-user]").forEach((b) => (b.onclick = async () => {
      await api(`/api/admin/whitelist/users/${b.dataset.disableUser}/disable`, { method: "POST" });
      await renderWhitelist();
    }));
    el.querySelectorAll("[data-enable-user]").forEach((b) => (b.onclick = async () => {
      await api(`/api/admin/whitelist/users/${b.dataset.enableUser}/enable`, { method: "POST" });
      await renderWhitelist();
    }));
    el.querySelectorAll("[data-setpw-admin]").forEach((b) => (b.onclick = async () => {
      const password = prompt("Nueva contraseña para este administrador (mínimo 8 caracteres, con letra y número):");
      if (!password) return;
      try {
        await api(`/api/admin/whitelist/admins/${b.dataset.setpwAdmin}/set-password`, {
          method: "POST", body: JSON.stringify({ password }),
        });
        await renderWhitelist();
      } catch (err) { alert(err.message); }
    }));
    el.querySelectorAll("[data-setpw-user]").forEach((b) => (b.onclick = async () => {
      const password = prompt("Nueva contraseña para este cliente (mínimo 8 caracteres, con letra y número):");
      if (!password) return;
      try {
        await api(`/api/admin/whitelist/users/${b.dataset.setpwUser}/set-password`, {
          method: "POST", body: JSON.stringify({ password }),
        });
        await renderWhitelist();
      } catch (err) { alert(err.message); }
    }));
    el.querySelectorAll("[data-del-user]").forEach((b) => (b.onclick = async () => {
      if (!confirm("¿Borrar este cliente? Se pierden sus conversaciones y su estudio si no queda nadie más en él. No se puede deshacer.")) return;
      try {
        await api(`/api/admin/whitelist/users/${b.dataset.delUser}`, { method: "DELETE" });
        await renderWhitelist();
      } catch (err) { alert(err.message); }
    }));
  }

  // ---------- Modelo de IA ----------
  async function renderModel() {
    const el = document.getElementById("page-inner");
    el.innerHTML = "Cargando…";
    try {
      const [modelsRes, settingsRes] = await Promise.all([
        api("/api/admin/models"),
        api("/api/admin/settings"),
      ]);
      state.models = modelsRes.models;
      state.modelsConfigured = modelsRes.configured;
      state.defaultModel = settingsRes.defaultModel;
    } catch (err) {
      el.innerHTML = `<div class="notice err">${escapeHtml(err.message)}</div>`;
      return;
    }

    if (!state.modelsConfigured) {
      el.innerHTML = `
        <h1>Modelo de IA</h1>
        <div class="notice err">Falta OPENROUTER_API_KEY en el servidor — no se puede elegir modelo hasta configurarla.</div>`;
      return;
    }

    el.innerHTML = `
      <h1>Modelo de IA</h1>
      <div class="sub">Único modelo usado por todos los estudios — los tenants no pueden elegir el suyo. Se sirve vía OpenRouter.</div>
      <div class="card" style="max-width:520px">
        <div class="field">
          <label>Modelo de la plataforma</label>
          <select id="model-select" style="width:100%;padding:10px;border-radius:8px;border:1px solid var(--border);background:var(--bg-input);color:var(--text)">
            ${state.models.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === state.defaultModel ? "selected" : ""}>${escapeHtml(m.name)}</option>`).join("")}
          </select>
          <div class="model-price" id="model-price"></div>
        </div>
        <button class="btn-primary" id="save-model" style="margin-top:14px">Guardar</button>
        <div class="save-msg" id="save-msg"></div>
      </div>`;

    const select = document.getElementById("model-select");
    const updatePrice = () => {
      const m = state.models.find((x) => x.id === select.value);
      document.getElementById("model-price").textContent = m
        ? `$${m.promptPricePerM.toFixed(2)} / $${m.completionPricePerM.toFixed(2)} por millón de tokens (entrada/salida)` : "";
    };
    updatePrice();
    select.onchange = updatePrice;

    document.getElementById("save-model").onclick = async () => {
      const btn = document.getElementById("save-model");
      const msg = document.getElementById("save-msg");
      btn.disabled = true;
      try {
        await api("/api/admin/settings/model", { method: "POST", body: JSON.stringify({ model: select.value }) });
        msg.className = "save-msg ok";
        msg.textContent = "Guardado.";
      } catch (err) {
        msg.className = "save-msg err";
        msg.textContent = err.message;
      }
      btn.disabled = false;
    };
  }

  // ---------- Estudios (solo lectura) ----------
  // trial_ends_at es la fecha de corte guardada al crear el estudio (createTenant
  // en db.js) — de ahí calculamos días restantes, sin necesitar un job aparte.
  function trialRemaining(t) {
    if (t.plan !== "trial" || !t.trialEndsAt) return { label: "-", cls: "", tooltip: "", sortValue: null };
    const end = new Date(t.trialEndsAt.replace(" ", "T") + "Z");
    const days = Math.ceil((end - Date.now()) / 86400000);
    const tooltip = `Vence: ${t.trialEndsAt} UTC`;
    if (days <= 0) return { label: "Expirado", cls: "err", tooltip, sortValue: days };
    return { label: `${days} día${days === 1 ? "" : "s"}`, cls: days <= 3 ? "warn" : "ok", tooltip, sortValue: days };
  }

  async function renderTenants() {
    const el = document.getElementById("page-inner");
    el.innerHTML = "Cargando…";
    try {
      state.tenants = (await api("/api/admin/tenants")).tenants;
    } catch (err) {
      el.innerHTML = `<div class="notice err">${escapeHtml(err.message)}</div>`;
      return;
    }
    state.tenantSortDir = state.tenantSortDir || "asc";
    drawTenantsTable();
  }

  function drawTenantsTable() {
    const el = document.getElementById("page-inner");
    const arrow = state.tenantSortDir === "asc" ? "▲" : "▼";
    el.innerHTML = `
      <h1>Estudios</h1>
      <div class="sub">Vista general de todos los estudios dados de alta.</div>
      <table class="admin-table">
        <thead><tr><th>Estudio</th><th>Plan</th><th>Estado</th><th id="trial-sort" style="cursor:pointer">Prueba restante ${arrow}</th><th>Límite mensual</th><th>Consultas (mes)</th><th>Creado</th></tr></thead>
        <tbody>${state.tenants.map((t) => {
          const trial = trialRemaining(t);
          return `
          <tr>
            <td>${escapeHtml(t.name)}</td>
            <td>${t.plan === "pro" ? "Pro" : "Prueba"}</td>
            <td><span class="pill ${t.subscriptionStatus === "active" ? "ok" : t.subscriptionStatus === "trialing" ? "warn" : "err"}">${escapeHtml(t.subscriptionStatus)}</span></td>
            <td title="${escapeHtml(trial.tooltip)}">${trial.cls ? `<span class="pill ${trial.cls}">${trial.label}</span>` : trial.label}</td>
            <td class="limit-cell" data-tenant-id="${t.id}">
              <div class="limit-view">
                ${t.monthlyMessageLimit > 0 ? `${t.monthlyMessageLimit}/mes` : `<span class="pill ok">Tarifa plana</span>`}
                <button class="btn-small edit-limit-btn">Editar</button>
              </div>
              <div class="limit-edit" style="display:none">
                <label style="display:flex;align-items:center;gap:5px;font-size:12px;margin-bottom:5px">
                  <input type="checkbox" class="limit-unlimited-input" ${t.monthlyMessageLimit <= 0 ? "checked" : ""} /> Tarifa plana
                </label>
                <input type="number" min="1" class="limit-value-input" value="${t.monthlyMessageLimit > 0 ? t.monthlyMessageLimit : ""}" ${t.monthlyMessageLimit <= 0 ? "disabled" : ""} style="width:80px" />
                <button class="btn-small save-limit-btn">Guardar</button>
                <button class="btn-small cancel-limit-btn">Cancelar</button>
              </div>
            </td>
            <td>${t.usage.messages}</td>
            <td>${escapeHtml((t.createdAt || "").slice(0, 10))}</td>
          </tr>`;
        }).join("") || `<tr><td colspan="7" style="color:var(--text-dim)">Sin estudios todavía.</td></tr>`}
        </tbody>
      </table>`;

    document.getElementById("trial-sort").onclick = () => {
      state.tenantSortDir = state.tenantSortDir === "asc" ? "desc" : "asc";
      const dir = state.tenantSortDir === "asc" ? 1 : -1;
      state.tenants = [...state.tenants].sort((a, b) => {
        const av = trialRemaining(a).sortValue, bv = trialRemaining(b).sortValue;
        if (av === null && bv === null) return 0;
        if (av === null) return 1; // los que no están en trial siempre al final
        if (bv === null) return -1;
        return (av - bv) * dir;
      });
      drawTenantsTable();
    };

    el.querySelectorAll(".edit-limit-btn").forEach((btn) => (btn.onclick = () => {
      const cell = btn.closest(".limit-cell");
      cell.querySelector(".limit-view").style.display = "none";
      cell.querySelector(".limit-edit").style.display = "block";
    }));
    el.querySelectorAll(".cancel-limit-btn").forEach((btn) => (btn.onclick = () => {
      const cell = btn.closest(".limit-cell");
      cell.querySelector(".limit-view").style.display = "";
      cell.querySelector(".limit-edit").style.display = "none";
    }));
    el.querySelectorAll(".limit-unlimited-input").forEach((cb) => (cb.onchange = () => {
      const numInput = cb.closest(".limit-cell").querySelector(".limit-value-input");
      numInput.disabled = cb.checked;
      if (cb.checked) numInput.value = "";
    }));
    el.querySelectorAll(".save-limit-btn").forEach((btn) => (btn.onclick = async () => {
      const cell = btn.closest(".limit-cell");
      const unlimited = cell.querySelector(".limit-unlimited-input").checked;
      const messageLimit = cell.querySelector(".limit-value-input").value;
      if (!unlimited && !messageLimit) { alert("Ingresá un límite mensual o marcá tarifa plana."); return; }
      try {
        await api(`/api/admin/tenants/${cell.dataset.tenantId}/limit`, {
          method: "POST", body: JSON.stringify({ unlimited, messageLimit }),
        });
        await renderTenants();
      } catch (err) { alert(err.message); }
    }));
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  render();
})();
