const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { currentTarget, hash, pageOf, selectContext, validateGuide, PROMPT_VERSION } = require("./context");
const { GuideCache, RateLimits, Slots, Circuit, Usage } = require("./controls");
const { createGemini } = require("./providers/gemini");
const { AIError } = require("./errors");

const unavailable = "AI explanations are temporarily unavailable. You can still search, open, and read lesson notes.";
const unavailableMessages = {
  stale: "The shared lesson changed. Ask Beacon again about the current page.",
  usage_limit: "Gemini’s request limit has been reached. You can still use lesson notes.",
  budget: "Gemini’s request limit has been reached. You can still use lesson notes.",
  reservation_missing: "The Gemini spending check is missing. Ask the classroom administrator to apply the signed Gemini reservations migration in Supabase.",
  reservation_fingerprint: "The Production reservation secret does not match the fingerprint saved in this Supabase project. Ask the classroom administrator to check the Vercel deployment settings.",
  reservation_denied: "Supabase rejected the Gemini spending check. Ask the classroom administrator to verify the reservation secret fingerprint and classroom AI permissions.",
  reservation_unavailable: "The Supabase spending check is temporarily unavailable. You can still use lesson notes.",
  unconfigured: "The Gemini API key is missing from this deployment. Ask the classroom administrator to check the Production secret and redeploy.",
  credentials: "Google rejected the Gemini API key. Ask the classroom administrator to check the Production secret and redeploy.",
  permission: "Google denied access to Gemini. Ask the classroom administrator to check the API key restrictions and project access.",
  billing: "Google requires payment for this Gemini project. Ask the classroom administrator to check its AI Studio billing balance.",
  model: "The selected Gemini model is unavailable to this Google project. Ask the classroom administrator to check the configured model.",
  quota: "The Google project reached its Gemini API quota. You can still use lesson notes.",
  rate: "The Google project reached its Gemini rate limit. Try again shortly.",
  timeout: "Gemini took too long to answer. Try again or open a lesson note."
};
const insufficient = "Beacon couldn’t find enough in the shared lesson to answer that question.";
const cancelled = new AIError("cancelled");
const sharedQuestion = /^explain (?:why )?line \d{1,4}(?: (?:is incorrect|is correct|works|fails))?[.!?]?$/i;

async function localGuide(question, intent, lesson, resolveCues) {
  const { room, cues, scene, currentCueId, active } = lesson;
  const target = intent.category === "navigate" && await currentTarget(scene, active ? "" : room, intent);
  if (target) return { route: "local", action: "navigate", target };
  if (intent.currentPage) return { route: "local", message: "There is no active shared page." };
  const matches = resolveCues(question, intent, cues, currentCueId, active);
  if (intent.category === "notes" && matches.length) {
    return { route: "local", action: "guide", steps: matches.map((cue) => ({ cueId: cue.id, explanation: cue.text })) };
  }
  const action = intent.category === "read" ? "read" : "navigate";
  if (matches.length > 1) return { route: "local", action: "choose", choiceAction: action, cueIds: matches.map(({ id }) => id) };
  if (matches.length) return { route: "local", action, cueId: matches[0].id };
  return { route: "local", message: intent.category === "unsupported" ? insufficient : "No matching lesson note was found." };
}

function visualReference(question, { cues, scene, active }, { rankCues, textScore, words }) {
  if (!/^where (?:is|are)\b/i.test(question)) return null;
  const terms = words(question);
  if (!terms.length) return null;
  const page = active || pageOf(scene);
  const matches = rankCues(question, cues, page).filter(({ cue }) => {
    const { sourceId, pageIndex, blockIndex, x, y, label, excerpt } = cue.reference;
    return (!page || (sourceId === page.sourceId && pageIndex === page.pageIndex)) &&
      sourceId && Number.isSafeInteger(pageIndex) && (Number.isSafeInteger(blockIndex) ||
        (Number.isFinite(x) && Number.isFinite(y))) && textScore(terms, label + " " + excerpt) === terms.length;
  });
  if (!matches.length) return null;
  const cueIds = matches.slice(0, 3).map(({ cue }) => cue.id);
  return cueIds.length === 1 ? { route: "local", action: "navigate", cueId: cueIds[0] } :
    { route: "local", action: "choose", choiceAction: "navigate", cueIds };
}

function createAIService(config, options = {}) {
  const now = options.now || Date.now;
  const provider = options.provider || createGemini(config.gemini, options.request, now);
  const cache = options.cache || new GuideCache(config.cacheEntries, config.cacheTtl, now);
  const limits = new RateLimits(now);
  const slots = new Slots(config.concurrency, config.queue);
  const circuit = new Circuit(now);
  const usage = new Usage(config, now);
  const inFlight = new Map();
  const shutdown = new AbortController();

  function externalPolicy(room, access) {
    return Boolean(config.enabled && config.externalAllowed && config.provider === provider.name &&
      config.approvedRooms.has(room) && access?.external && (!config.supabase || config.supabase.geminiQuotaSecret));
  }

  function status(room, access) {
    const external = externalPolicy(room, access);
    return {
      external, images: external && config.imagesAllowed,
      state: !external ? "local" : provider.configured && !shutdown.signal.aborted &&
        !circuit.unavailable() && usage.available() ? "ready" : "unavailable"
    };
  }

  function key(model, question, lesson, context, shared) {
    const normalized = shared ? question.trim().replace(/\s+/g, " ").replace(/[.!?]$/, "").toLowerCase() : question.trim();
    const { scope, room, revision, materialRevision, active, access } = lesson;
    // Keep private questions isolated by the trusted subject. Fingerprint the transmitted evidence and destinations.
    return hash(JSON.stringify([PROMPT_VERSION, scope, room, revision, materialRevision,
      active || pageOf(lesson.scene), model, access.role,
      shared ? null : access.user, normalized, context.targets.size,
      context.payload.contents[0].parts.map((part) => {
        if (part.inlineData) return hash(part.inlineData.data);
        const { sources } = JSON.parse(part.text);
        return sources;
      }), [...context.targets], context.output]));
  }

  async function generate(context, lesson, signal, deadline, event) {
    await slots.take(signal);
    let finish;
    let failure;
    try {
      signal.throwIfAborted();
      finish = circuit.enter();
      let model = provider.model;
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        if (!lesson.isCurrent()) throw new AIError("stale");
        if (!limits.take([["provider", config.globalRate], ["room:" + lesson.room, config.roomRate]])) {
          throw new AIError("usage_limit");
        }
        const estimate = provider.cost(model, { input: context.input, output: context.output, thinking: context.output });
        const reconcile = usage.reserve(estimate);
        try {
          if (config.supabase && !lesson.reserveProviderRequest) throw new AIError("reservation_unavailable");
          if (lesson.reserveProviderRequest) await lesson.reserveProviderRequest(estimate, signal);
          signal.throwIfAborted();
        } catch (error) {
          reconcile(0);
          throw error;
        }
        event.model = model;
        event.providerRequests = (event.providerRequests || 0) + 1;
        if (attempt) event.retries = attempt;
        let charge = estimate;
        let billing;
        try {
          const result = await provider.generate(model, context.payload, signal);
          billing = result.usage;
          const steps = validateGuide(result.answer, context);
          if (!lesson.isCurrent()) throw new AIError("stale");
          signal.throwIfAborted();
          return { model, steps };
        } catch (error) {
          billing ||= error.usage;
          if (!billing && error instanceof AIError && !error.mayBeBilled && !signal.aborted &&
              !["invalid_guide", "stale"].includes(error.code)) charge = 0;
          if (!["cancelled", "shutdown", "stale"].includes(error.code)) {
            event.providerFailures = (event.providerFailures || 0) + 1;
          }
          if (signal.aborted) throw signal.reason;
          if (attempt >= config.retries) throw error;
          if (error.code === "model" && provider.fallback && model === provider.model) {
            model = provider.fallback;
          } else if (!error.retryable) {
            throw error;
          }
          const backoff = Math.max(error.retryMs || 0, 250 * (2 ** attempt) * (0.5 + (options.random || Math.random)()));
          if (now() + backoff >= deadline) throw error;
          // Reconcile before waiting so concurrent requests see the current available budget.
          event.backoff = backoff;
        } finally {
          if (billing) {
            charge = provider.cost(event.model, billing);
            event.attemptsWithUsage = (event.attemptsWithUsage || 0) + 1;
            event.inputTokens = (event.inputTokens || 0) + billing.input;
            event.outputTokens = (event.outputTokens || 0) + billing.output;
            event.thinkingTokens = (event.thinkingTokens || 0) + billing.thinking;
          }
          event.cost = (event.cost || 0) + charge;
          reconcile(charge);
        }
        await (options.delay || delay)(event.backoff, undefined, { signal });
        delete event.backoff;
      }
    } catch (error) {
      failure = signal.aborted ? signal.reason : error;
      throw failure;
    } finally {
      finish?.(failure);
      slots.release();
    }
  }

  function subscribe(operation, signal) {
    if (signal?.aborted) return Promise.reject(cancelled);
    operation.users++;
    return new Promise((resolve, reject) => {
      const leave = () => {
        signal?.removeEventListener("abort", cancel);
        if (--operation.users === 0 && !operation.settled) operation.controller.abort(cancelled);
      };
      const cancel = () => { leave(); reject(cancelled); };
      signal?.addEventListener("abort", cancel, { once: true });
      const settle = (callback) => (result) => {
        if (!signal?.aborted) {
          leave();
          callback(result);
        }
      };
      operation.promise.then(settle(resolve), settle(reject));
    });
  }

  async function guide(question, lesson, signal) {
    const start = now();
    const lessonRules = await import("../../public/lesson-intent.mjs");
    const intent = lessonRules.lessonIntent(question);
    const event = { id: randomUUID(), category: intent.category, route: "local", outcome: "success" };
    let spentByOperation = false;
    try {
      if (signal?.aborted) throw cancelled;
      if (!["explain", "visual", "guide"].includes(intent.category)) {
        return await localGuide(question, intent, lesson, lessonRules.resolveCues);
      }
      const exact = intent.category === "visual" && visualReference(question, lesson, lessonRules);
      if (exact) return exact;
      if (!externalPolicy(lesson.room, lesson.access)) {
        return { route: "local", message: "This classroom uses lesson notes. Ask Beacon to find or read a note." };
      }
      if (/\b\S+@\S+\.[a-z]{2,}\b|\b(?:student\s*(?:id|number)|phone\s*number)\s*[:=]\s*\S+/i.test(question)) {
        return { route: "local", message: "Remove personal contact details or student identifiers before asking Beacon for an explanation." };
      }
      if (!limits.take([["ingress", Math.max(500, config.globalRate * 4)], ["user:" + lesson.access.user, config.userRate]])) {
        throw new AIError("usage_limit");
      }
      const context = await selectContext({ question, intent, ...lesson, config });
      if (signal?.aborted) throw cancelled;
      if (!context) return { route: "local", message: insufficient };
      const shared = sharedQuestion.test(question.trim().replace(/\s+/g, " "));
      const modelKey = (model) => key(model, question, lesson, context, shared);
      for (const model of [provider.model, provider.fallback].filter(Boolean)) {
        const steps = cache.get(modelKey(model));
        if (steps) {
          Object.assign(event, { route: "cache", model, provider: provider.name, outcome: "hit" });
          return { route: "ai", steps, ...(steps.length ? {} : { message: insufficient }) };
        }
      }
      if (!provider.configured) throw new AIError("unconfigured");
      const cacheKey = modelKey(provider.model);
      let operation = inFlight.get(cacheKey);
      event.provider = provider.name;
      if (!operation || operation.controller.signal.aborted) {
        event.route = "misses";
        if (inFlight.size >= config.concurrency + config.queue) throw new AIError("busy");
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new AIError("timeout")), Math.max(1, start + config.timeout - now()));
        const combined = AbortSignal.any([controller.signal, shutdown.signal]);
        const providerEvent = { ...event };
        operation = { controller, users: 0, settled: false };
        inFlight.set(cacheKey, operation);
        const ownOperation = operation;
        spentByOperation = true;
        operation.promise = generate(context, lesson, combined, start + config.timeout, providerEvent).then(({ model, steps }) => {
          if (steps.length && lesson.isCurrent() && !combined.aborted) cache.set(modelKey(model), steps);
          if (!steps.length) providerEvent.outcome = "insufficient";
          return steps;
        }).catch((error) => {
          providerEvent.outcome = error.code || "unavailable";
          throw error;
        }).finally(() => {
          clearTimeout(timer);
          ownOperation.settled = true;
          if (inFlight.get(cacheKey) === ownOperation) inFlight.delete(cacheKey);
          usage.record({ ...providerEvent, durationMs: now() - start });
        });
        operation.promise.catch(() => {});
      } else {
        event.route = "coalesced";
      }
      const steps = await subscribe(operation, signal);
      if (!lesson.isCurrent()) throw new AIError("stale");
      return { route: "ai", steps, ...(steps.length ? {} : { message: insufficient }) };
    } catch (error) {
      event.outcome = error.code || "unavailable";
      if (event.route === "local") event.route = "unavailable";
      if (event.outcome === "cancelled") throw error;
      const message = Object.hasOwn(unavailableMessages, event.outcome) ? unavailableMessages[event.outcome] : unavailable;
      return { route: "unavailable", message };
    } finally {
      if (!spentByOperation) usage.record({ ...event, durationMs: now() - start });
    }
  }

  return {
    guide, status,
    usage: () => ({ provider: provider.name, pricingVerified: provider.priceDate, ...usage.summary() }),
    close: () => {
      shutdown.abort(new AIError("shutdown"));
      cache.clear?.();
    }
  };
}

module.exports = { createAIService };
