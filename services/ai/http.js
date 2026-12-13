const { roomPattern } = require("./config");

async function guideRequest(request, response, { principal, access, ai, config, denied, readJson, sendJson, lessonFor }) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
    request.resume();
    return sendJson(response, 415, { error: "Send a JSON lesson question." });
  }
  let body;
  try {
    body = await readJson(request, 8192);
  } catch (error) {
    if (!response.destroyed) sendJson(response, error.status || 400, { error: error.message });
    return;
  }
  const { room, question, currentCueId, cueIds } = body || {};
  const active = body?.active == null ? null : { sourceId: body.active.sourceId, pageIndex: body.active.pageIndex };
  const allowedFields = ["room", "question", "currentCueId", "cueIds", "active", "includePresentation", "allowExternalAI"];
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((field) => !allowedFields.includes(field)) ||
      typeof room !== "string" || !roomPattern.test(room) || typeof question !== "string" ||
      !question.trim() || question.length > config.maxQuestion ||
      (body.allowExternalAI !== undefined && typeof body.allowExternalAI !== "boolean") ||
      (body.includePresentation !== undefined && typeof body.includePresentation !== "boolean") ||
      (cueIds !== undefined && (!Array.isArray(cueIds) || cueIds.length > 12 ||
        cueIds.some((id) => typeof id !== "string" || !id || id.length > 120))) ||
      (currentCueId != null && (typeof currentCueId !== "string" || currentCueId.length > 120)) ||
      (active != null && (typeof active.sourceId !== "string" || !active.sourceId || active.sourceId.length > 80 ||
        !Number.isSafeInteger(active.pageIndex) || active.pageIndex < 0))) {
    return sendJson(response, 400, { error: "Enter a valid lesson question and reference." });
  }
  const membership = await access.forRoom(principal, room);
  if (!membership) return denied();
  const permission = config.supabase && body.allowExternalAI !== true ? { ...membership, external: false } : membership;
  const lesson = await lessonFor(room, { includePresentation: body.includePresentation === true });
  if ([currentCueId, ...(cueIds || [])].some((id) => id && !lesson.cues.some((cue) => cue.id === id))) {
    return sendJson(response, 400, { error: "That note is unavailable in this classroom." });
  }
  const onActivePage = (reference) => reference?.sourceId === active?.sourceId && reference?.pageIndex === active?.pageIndex;
  const scene = !active || onActivePage(lesson.scene) ? lesson.scene : null;
  if (active && !scene && !lesson.cues.some(({ reference }) => onActivePage(reference))) {
    return sendJson(response, 400, { error: "That page has no shared reference in this classroom." });
  }
  const controller = new AbortController();
  if (response.destroyed) return;
  response.once("close", () => controller.abort());
  try {
    const result = await ai.guide(question.trim(), {
      ...lesson, room, scope: config.tenant, scene, active: active || null, currentCueId, access: permission
    }, controller.signal);
    if (!response.destroyed) sendJson(response, 200, result);
  } catch (error) {
    if (error.code !== "cancelled") throw error;
  }
}

module.exports = { guideRequest };
