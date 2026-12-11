const { createHash, timingSafeEqual } = require("node:crypto");
const { roomPattern } = require("./config");

const digest = (value) => createHash("sha256").update(value).digest();
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function createAccess(config) {
  const expected = config.gateway && digest(config.gatewayToken);
  return {
    principal(request) {
      const { headers } = request;
      if (!config.gateway) {
        const host = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(headers.host || "");
        const forwarded = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"]
          .some((name) => headers[name]);
        const external = config.localAI && host && !forwarded && loopback.has(request.socket.remoteAddress);
        return { external, user: "local", admin: external };
      }
      const token = headers["x-beacon-gateway-token"];
      const user = headers["x-beacon-user"];
      const rooms = headers["x-beacon-rooms"];
      if (typeof token !== "string" || token.length > 256 || !timingSafeEqual(digest(token), expected) ||
          typeof user !== "string" || !/^[A-Za-z0-9_.@:-]{1,200}$/.test(user) ||
          typeof rooms !== "string" || rooms.length > 6000) return null;
      const membership = new Map();
      for (const permission of rooms.split(",").filter(Boolean)) {
        const [room, role, extra] = permission.trim().split(":");
        if (extra !== undefined || !roomPattern.test(room) || !["student", "lecturer"].includes(role) ||
            membership.has(room)) return null;
        membership.set(room, role);
      }
      return {
        external: headers["x-beacon-external-ai"] === "true", user, membership,
        admin: headers["x-beacon-admin"] === "true"
      };
    },
    forRoom(principal, room, write = false) {
      if (!principal) return null;
      const role = config.gateway ? principal.membership.get(room) : "demo";
      if (!role || (config.gateway && write && role !== "lecturer")) return null;
      return { external: principal.external, user: principal.user, role };
    }
  };
}

function sameOrigin(request, trustedGateway) {
  const { origin, host, "sec-fetch-site": site, "x-forwarded-host": forwarded } = request.headers;
  if (site === "cross-site" || site === "same-site") return false;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return ["http:", "https:"].includes(url.protocol) &&
      (url.host === host || (trustedGateway && url.host === forwarded));
  } catch {
    return false;
  }
}

module.exports = { createAccess, sameOrigin };
