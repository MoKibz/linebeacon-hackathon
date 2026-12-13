const { createHash, createHmac, randomUUID } = require("node:crypto");
const { sameOrigin } = require("./ai/access");
const { guideRequest } = require("./ai/http");
const { AIError } = require("./ai/errors");
const { pageOf } = require("./ai/context");
const { classroomPresentation, isSlideImage, uuid } = require("./classroom-presentation");
const { classroomAudio } = require("./classroom-audio");

const cookieName = "beacon_session";
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const roomName = /^[a-z0-9-]{1,80}$/;
const cueIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cueFields = "id,created_at,reference,text,notes,live";

function classroomCue({ created_at, ...cue }) {
  return { ...cue, createdAt: created_at };
}

function noteContent(body) {
  const { reference, text, notes } = body;
  if (typeof text !== "string" || !text.trim() || text.length > 4000 ||
      (notes !== undefined && (typeof notes !== "string" || notes.length > 12000)) ||
      !["code", "table", "slide"].includes(reference?.kind) ||
      typeof reference.targetId !== "string" || !reference.targetId.trim() ||
      typeof reference.label !== "string" || !reference.label.trim() || typeof reference.excerpt !== "string") return null;
  const isSlide = reference.kind === "slide";
  if (isSlide && (typeof reference.sourceId !== "string" || !uuid.test(reference.sourceId) ||
      !Number.isInteger(reference.pageIndex) || reference.pageIndex < 0 || reference.pageIndex >= 5000 ||
      ![reference.x, reference.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) ||
      !isSlideImage(reference.snapshot, 320000))) return null;
  return {
    text: text.trim(), notes: notes?.trim() || null, live: false,
    reference: {
      targetId: reference.targetId.slice(0, 120), label: reference.label.slice(0, 160),
      kind: reference.kind, excerpt: reference.excerpt.slice(0, 600),
      ...(isSlide && { sourceId: reference.sourceId, pageIndex: reference.pageIndex,
        x: reference.x, y: reference.y, snapshot: reference.snapshot })
    }
  };
}

function createSupabasePilot(settings, request = fetch) {
  const cookie = (token, age) => cookieName + "=" + token + "; Max-Age=" + age +
    "; Path=/; HttpOnly; SameSite=Lax" + (settings.secureCookie ? "; Secure" : "");

  async function api(path, { token, body, method, prefer, signal } = {}) {
    const timeout = AbortSignal.timeout(6000);
    return request(new URL(path, settings.origin), {
      method, redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: {
        apikey: settings.publishableKey,
        ...(token && { Authorization: "Bearer " + token }),
        ...(prefer && { Prefer: prefer }),
        ...(body && { "Content-Type": "application/json" })
      },
      body: body && JSON.stringify(body)
    });
  }

  function sessionToken(req) {
    const token = req.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
    return jwt.test(token || "") ? token : null;
  }

  async function signedInUser(req) {
    const token = sessionToken(req);
    if (!token) return null;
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

  async function writeCue(method, token, room, id, content) {
    const filtered = "/rest/v1/cues?" + new URLSearchParams({
      id: "eq." + id, room_id: "eq." + room, select: cueFields
    });
    const options = { token, prefer: "return=representation" };
    if (method === "DELETE") return api(filtered, { ...options, method });
    const update = () => api(filtered, { ...options, method: "PATCH", body: content });
    const changed = await update();
    if (!changed.ok || (await changed.clone().json()).length) return changed;
    const created = await api("/rest/v1/cues", {
      ...options, method: "POST", body: { id, room_id: room, ...content }
    });
    // A retried create can race with the original insert. The update remains scoped to the room.
    return created.status === 409 ? update() : created;
  }

  async function handle(req, res, url, { ai, config, sendJson, readJson }) {
    const endpoint = url.pathname;
    const deny = (status = 403) => {
      req.resume();
      return sendJson(res, status, { error: status === 401 ? "Sign in to open this classroom." : "You cannot access that classroom." });
    };
    if (req.method !== "GET" && !sameOrigin(req, false)) return deny();
    if (endpoint === "/api/presentation") {
      return classroomPresentation(req, res, url, { api, token: sessionToken(req), readJson, sendJson, deny });
    }
    if (endpoint === "/api/audio") {
      return classroomAudio(req, res, url, { api, token: sessionToken(req), readJson, sendJson, deny });
    }
    if (endpoint === "/api/session" && req.method === "POST") {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return deny();
      let body;
      try {
        body = await readJson(req, 8192);
      } catch {
        return sendJson(res, 400, { error: "Enter your classroom email and password." });
      }
      const { email, password } = body || {};
      if (typeof email !== "string" || email.length > 320 || !email.includes("@") ||
          typeof password !== "string" || !password || password.length > 1024) {
        return sendJson(res, 400, { error: "Enter your classroom email and password." });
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
    const writingCue = endpoint === "/api/cues" && ["PUT", "DELETE"].includes(req.method);
    if (req.method !== "GET" && !writingCue && !(endpoint === "/api/guide" && req.method === "POST")) return deny();

    const principal = await signedInUser(req);
    const room = url.searchParams.get("room") || "coding-demo";
    const access = {
      async forRoom(user, id) {
        if (!roomName.test(id)) return null;
        const [membership] = await select("room_members", {
          select: "role,external_ai_allowed", room_id: "eq." + id, user_id: "eq." + user.id, limit: "1"
        }, user.token);
        if (!["student", "lecturer"].includes(membership?.role)) return null;
        const checkExternal = endpoint === "/api/guide" && settings.geminiQuotaSecret && config.enabled && config.externalAllowed &&
          config.provider === "gemini" && config.approvedRooms.has(id) && membership.external_ai_allowed === true;
        const [classroom] = checkExternal ? await select("rooms", {
          select: "external_ai_allowed", id: "eq." + id, limit: "1"
        }, user.token) : [];
        return { user: user.id, role: membership.role, external: classroom?.external_ai_allowed === true };
      }
    };
    if (endpoint === "/api/session") {
      const permission = principal && await access.forRoom(principal, room);
      return sendJson(res, 200, {
        mode: "supabase", signedIn: Boolean(principal), canRead: Boolean(permission),
        ...(permission && { role: permission.role })
      });
    }
    if (!principal) return deny(401);

    if (writingCue) {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
        req.resume();
        return sendJson(res, 415, { error: "Send a JSON lesson note." });
      }
      let body;
      try {
        body = await readJson(req, 400000);
      } catch (error) {
        return sendJson(res, error.status || 400, { error: "Could not read the lesson note." });
      }
      if (!body || typeof body.room !== "string" || !roomName.test(body.room)) return deny();
      const permission = await access.forRoom(principal, body.room);
      if (permission?.role !== "lecturer") return deny();
      if (typeof body.id !== "string" || !cueIdPattern.test(body.id)) {
        return sendJson(res, 400, { error: "Choose a valid lesson note." });
      }
      const removing = req.method === "DELETE";
      const content = removing ? null : noteContent(body);
      if (!removing && !content) return sendJson(res, 400, { error: "Choose a lesson reference and enter an explanation." });
      const result = await writeCue(req.method, principal.token, body.room, body.id, content);
      if ([401, 403].includes(result.status)) return deny(result.status);
      if (!result.ok) return sendJson(res, 503, { error: "Could not save the lesson note. Try again." });
      const [cue] = await result.json();
      if (removing) return sendJson(res, 200, { removed: Boolean(cue) });
      return cue ? sendJson(res, 200, { cue: classroomCue(cue) }) :
        sendJson(res, 409, { error: "Could not save that note. Close the editor and try again." });
    }

    const rpc = (name, id, signal) => api("/rest/v1/rpc/" + name, {
      token: principal.token, method: "POST", body: { p_room: id }, signal
    });
    async function readGuideSlide(id) {
      try {
        const result = await rpc("read_classroom_guide_slide", id);
        if (!result.ok) return null;
        const slide = await result.json();
        return slide?.kind === "slide" && pageOf(slide) ? slide : null;
      } catch {
        return null;
      }
    }
    const lessonFor = async (id, { includePresentation = false } = {}) => {
      const records = select("cues", {
        select: cueFields, room_id: "eq." + id,
        order: "created_at.desc,id.desc", limit: "100"
      }, principal.token);
      const [notes, scene] = await Promise.all([records, includePresentation ? readGuideSlide(id) : null]);
      const cues = notes.reverse().map(classroomCue);
      const revision = createHash("sha256").update(JSON.stringify(cues)).digest("hex");
      return {
        cues, revision, scene, materialRevision: scene?.revision, isCurrent: () => true,
        async reserveProviderRequest(estimate, signal) {
          const issuedAt = Math.floor(Date.now() / 1000);
          const nonce = randomUUID();
          const fingerprint = createHash("sha256").update(settings.geminiQuotaSecret).digest();
          const proof = ["linebeacon-gemini-v2", id, principal.id, estimate, nonce, issuedAt].join("|");
          const result = await api("/rest/v1/rpc/reserve_classroom_gemini", {
            token: principal.token, method: "POST", signal,
            body: { p_room: id, p_estimated_nanos: estimate, p_nonce: nonce, p_issued_at: issuedAt,
              p_signature: createHmac("sha256", fingerprint).update(proof).digest("hex") }
          });
          if (result.status === 404) throw new AIError("reservation_missing");
          if ([401, 403].includes(result.status)) {
            const { message } = await result.json().catch(() => ({}));
            if (["Gemini reservation signature did not match.", "Gemini reservation fingerprint is missing."].includes(message)) {
              throw new AIError("reservation_fingerprint");
            }
            throw new AIError("reservation_denied");
          }
          if (!result.ok) throw new AIError("reservation_unavailable");
          if (await result.json() !== true) throw new AIError("usage_limit");
        }
      };
    };
    if (req.method === "POST") {
      return guideRequest(req, res, { principal, access, ai, config, denied: deny, readJson, sendJson, lessonFor });
    }
    const permission = await access.forRoom(principal, room);
    if (!permission) return deny();
    if (endpoint === "/api/guide") return sendJson(res, 200, ai.status(room, permission));
    const { cues, revision } = await lessonFor(room);
    const reset = url.searchParams.get("since") !== revision;
    return sendJson(res, 200, { cues: reset ? cues : [], reset, revision });
  }

  return handle;
}

module.exports = { createSupabasePilot };
