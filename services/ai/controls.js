const { AIError } = require("./errors");

class GuideCache {
  constructor(maxEntries, ttl, now) {
    this.entries = new Map();
    this.maxEntries = maxEntries;
    this.ttl = ttl;
    this.now = now;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (entry && entry.expires <= this.now()) this.delete(key);
    else if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      return entry.value;
    }
  }

  set(key, value) {
    if (!this.ttl || !this.maxEntries) return;
    this.delete(key);
    const timer = setTimeout(() => this.entries.delete(key), this.ttl).unref();
    this.entries.set(key, { value, expires: this.now() + this.ttl, timer });
    while (this.entries.size > this.maxEntries) this.delete(this.entries.keys().next().value);
  }

  delete(key) {
    clearTimeout(this.entries.get(key)?.timer);
    this.entries.delete(key);
  }

  clear() {
    for (const key of this.entries.keys()) this.delete(key);
  }
}

class RateLimits {
  constructor(now) {
    this.now = now;
    this.counters = new Map();
    this.minute = -1;
  }

  take(limits) {
    const minute = Math.floor(this.now() / 60000);
    if (this.minute !== minute) {
      this.counters.clear();
      this.minute = minute;
    }
    if (limits.some(([key, limit]) => (this.counters.get(key) || 0) >= limit)) return false;
    for (const [key] of limits) this.counters.set(key, (this.counters.get(key) || 0) + 1);
    return true;
  }
}

class Slots {
  constructor(limit, queueLimit) {
    this.limit = limit;
    this.queueLimit = queueLimit;
    this.active = 0;
    this.queue = [];
  }

  async take(signal) {
    signal.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
      return;
    }
    if (this.queue.length >= this.queueLimit) throw new AIError("busy");
    await new Promise((resolve, reject) => {
      const ready = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        this.queue.splice(this.queue.indexOf(ready), 1);
        reject(signal.reason);
      };
      this.queue.push(ready);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  release() {
    if (this.queue.length) this.queue.shift()();
    else this.active--;
  }
}

class Circuit {
  constructor(now) {
    this.now = now;
    this.failures = 0;
    this.until = 0;
    this.probe = false;
    this.generation = 0;
  }

  enter() {
    if (this.now() < this.until || this.probe) throw new AIError("cooldown");
    const probe = Boolean(this.until);
    this.probe = probe;
    const generation = this.generation;
    return (failure) => {
      if (generation !== this.generation) return;
      if (probe) this.probe = false;
      if (!failure) {
        this.until = this.failures = 0;
      } else if (!["cancelled", "shutdown", "budget", "usage_limit", "stale"].includes(failure.code)) {
        this.failures++;
        const permanent = ["credentials", "permission", "model", "billing"].includes(failure.code);
        if (probe || permanent || failure.retryMs || this.failures >= 3) {
          this.until = this.now() + Math.max(permanent ? 300000 : 30000, failure.retryMs || 0);
          this.generation++;
        }
      }
    };
  }

  unavailable() {
    return this.now() < this.until || this.probe;
  }
}

class Usage {
  constructor(config, now) {
    this.config = config;
    this.now = now;
    this.days = new Map();
    this.months = new Map();
    this.metrics = new Map();
    this.recent = [];
  }

  periods() {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const period = (periods, key) => {
      for (const [oldKey, value] of periods) {
        if (oldKey !== key && !value.reserved) periods.delete(oldKey);
      }
      if (!periods.has(key)) periods.set(key, { spent: 0, reserved: 0 });
      return periods.get(key);
    };
    return [period(this.days, day), period(this.months, month)];
  }

  reserve(cost) {
    const periods = this.periods();
    const limits = [this.config.dailyBudget, this.config.monthlyBudget].map((usd) => Math.floor(usd * 1e9));
    if (periods.some(({ spent, reserved }, i) => spent + reserved + cost > limits[i])) {
      throw new AIError("budget");
    }
    for (const period of periods) period.reserved += cost;
    return (actual) => {
      for (const period of periods) {
        period.reserved -= cost;
        period.spent += actual;
      }
    };
  }

  available() {
    const [day, month] = this.periods();
    return day.spent < this.config.dailyBudget * 1e9 && month.spent < this.config.monthlyBudget * 1e9;
  }

  record(event) {
    const key = event.category;
    if (!this.metrics.has(key)) this.metrics.set(key, {
      requests: 0, local: 0, cache: 0, coalesced: 0, misses: 0, providerRequests: 0, providerFailures: 0,
      attemptsWithUsage: 0, inputTokens: 0, outputTokens: 0, thinkingTokens: 0, cost: 0, durationMs: 0,
      retries: 0, outcomes: {}
    });
    const metrics = this.metrics.get(key);
    metrics.requests++;
    for (const kind of ["local", "cache", "coalesced", "misses"]) {
      if (event.route === kind) metrics[kind]++;
    }
    for (const field of ["providerRequests", "providerFailures", "attemptsWithUsage", "inputTokens",
      "outputTokens", "thinkingTokens", "cost", "durationMs", "retries"]) metrics[field] += event[field] || 0;
    metrics.outcomes[event.outcome] = (metrics.outcomes[event.outcome] || 0) + 1;
    this.recent.push(event);
    if (this.recent.length > 100) this.recent.shift();
  }

  summary() {
    const [day, month] = this.periods();
    const divide = (value, count) => count ? value / count : 0;
    const rows = [...this.metrics].map(([category, metrics]) => {
      const { cost, ...counts } = metrics;
      return { category, ...counts, estimatedUsd: cost / 1e9 };
    }).sort((a, b) => b.estimatedUsd - a.estimatedUsd);
    const sum = (field) => rows.reduce((value, row) => value + row[field], 0);
    const requests = sum("requests");
    return {
      requests, localPercentage: 100 * divide(sum("local"), requests),
      cacheHitPercentage: 100 * divide(sum("cache"), sum("cache") + sum("coalesced") + sum("misses")),
      averageInputTokens: divide(sum("inputTokens"), sum("attemptsWithUsage")),
      averageOutputTokens: divide(sum("outputTokens"), sum("attemptsWithUsage")),
      averageLatencyMs: divide(sum("durationMs"), requests),
      providerFailureRate: divide(sum("providerFailures"), sum("providerRequests")),
      estimatedDailyUsd: day.spent / 1e9, estimatedMonthlyUsd: month.spent / 1e9,
      categories: rows, recent: this.recent.map(({ cost, ...event }) => ({ ...event, estimatedUsd: (cost || 0) / 1e9 }))
    };
  }
}

module.exports = { GuideCache, RateLimits, Slots, Circuit, Usage };
