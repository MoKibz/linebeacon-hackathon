const { sameOrigin } = require("./ai/access");
const { guideRequest } = require("./ai/http");

const cookieName = "beacon_session";
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const roomName = /^[a-z0-9-]{1,80}$/;

function createSupabasePilot(settings, request = fetch) {
  const cookie = (token, age) => cookieName + "=" + token + "; Max-Age=" + age +
    "; Path=/; HttpOnly; SameSite=Lax" + (settings.secureCookie ? "; Secure" : "");

  async function api(path, { token, body, method } = {}) {
    return request(new URL(path, settings.origin), {
      method, redirect: "error", signal: AbortSignal.timeout(6000),
      headers: {
        apikey: settings.publishableKey,
        ...(token && { Authorization: "Bearer " + token }),
        ...(body && { "Content-Type": "application/json" })
      },
      body: body && JSON.stringify(body)
    });
  }

  async function signedInUser(req) {
    const token = req.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
    if (!jwt.test(token || "")) return null;
    const result = await api("/auth/v1/user", { token });
    if ([401, 403].includes(result.status)) return null;
    if (!result.ok) throw new Error("Authentication unavailable");
    const { id } = await result.json();
    return typeof id === "string" && id.length <= 80 ? { id, token } : null;
  }

  async function select(table, query, token) {
    const result = await api("/rest/v1/" + table + "?" + new URLSearchParams(query), { token });
    if (!result.ok) throw new Error("Classroom storage unavailable");
    return result.json();
  }

  async function handle(req, res, url, { ai, config, sendJson, readJson }) {
    const endpoint = url.pathname;
    const deny = (status = 403) => {
      req.resume();
      return sendJson(res, status, { error: status === 401 ? "Sign in to open this classroom." : "You cannot access that classroom." });
    };
    if (req.method !== "GET" && !sameOrigin(req, false)) return deny();
    if (endpoint === "/api/session" && req.method === "POST") {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return deny();
      let body;
      try {
        body = await readJson(req, 8192);
      } catch {
        return sendJson(res, 400, { error: "Enter your test student email and password." });
      }
      const { email, password } = body || {};
      if (typeof email !== "string" || email.length > 320 || !email.includes("@") ||
          typeof password !== "string" || !password || password.length > 1024) {
        return sendJson(res, 400, { error: "Enter your test student email and password." });
      }
      const result = await api("/auth/v1/token?grant_type=password", { method: "POST", body: { email: email.trim(), password } });
      if (result.status === 429) return sendJson(res, 429, { error: "Too many sign-in attempts. Try again shortly." });
      if ([400, 401, 403, 422].includes(result.status)) {
        return sendJson(res, 401, { error: "Check your email, password and account confirmation." });
      }
      if (!result.ok) throw new Error("Authentication unavailable");
      const { access_token: token, expires_in: expires } = await result.json();
      if (typeof token !== "string" || token.length > 3800 || !jwt.test(token) ||
          !Number.isFinite(expires) || expires < 1) throw new Error("Invalid session");
      res.setHeader("Set-Cookie", cookie(token, Math.min(Math.floor(expires), 3600)));
      return sendJson(res, 200, { signedIn: true });
    }
    if (endpoint === "/api/session" && req.method === "DELETE") {
      res.setHeader("Set-Cookie", cookie("", 0));
      return sendJson(res, 200, { signedIn: false });
    }
    if (!["/api/session", "/api/cues", "/api/guide"].includes(endpoint)) return deny();
    if (req.method !== "GET" && !(endpoint === "/api/guide" && req.method === "POST")) return deny();

    const principal = await signedInUser(req);
    const room = url.searchParams.get("room") || "coding-demo";
    const access = {
      async forRoom(user, id) {
        if (!roomName.test(id)) return null;
        const membership = await select("room_members", {
          select: "role", room_id: "eq." + id, user_id: "eq." + user.id, limit: "1"
        }, user.token);
        return ["student", "lecturer"].includes(membership[0]?.role) ?
          { user: user.id, role: membership[0].role, external: false } : null;
      }
    };
    if (endpoint === "/api/session") {
      const permission = principal && await access.forRoom(principal, room);
      return sendJson(res, 200, { mode: "supabase", signedIn: Boolean(principal), canRead: Boolean(permission) });
    }
    if (!principal) return deny(401);

    const lessonFor = async (id) => {
      const records = await select("cues", {
        select: "id,created_at,reference,text,notes,live", room_id: "eq." + id,
        order: "created_at.desc,id.desc", limit: "100"
      }, principal.token);
      const cues = records.reverse().map(({ created_at, ...cue }) => ({ ...cue, createdAt: created_at }));
      return { cues, revision: 1, scene: null, isCurrent: () => true };
    };
    if (req.method === "POST") {
      return guideRequest(req, res, { principal, access, ai, config, denied: deny, readJson, sendJson, lessonFor });
    }
    const permission = await access.forRoom(principal, room);
    if (!permission) return deny();
    if (endpoint === "/api/guide") return sendJson(res, 200, ai.status(room, permission));
    const { cues, revision } = await lessonFor(room);
    return sendJson(res, 200, { cues, reset: true, revision });
  }

  return handle;
}

module.exports = { createSupabasePilot };
