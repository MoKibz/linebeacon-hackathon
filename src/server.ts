import beacon from "../server.js";
import aiConfiguration from "../services/ai/config.js";

const config = aiConfiguration.readAIConfig({
  ...process.env,
  NODE_ENV: "production",
  BEACON_AI_ENABLED: "false"
});
if (!config.supabase) {
  throw new Error("Set BEACON_ACCESS_MODE=supabase for the hosted classroom preview.");
}

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("Invalid server configuration: PORT");
}
const server = beacon.createBeaconServer(config);
process.once("SIGTERM", server.shutdown);
process.once("SIGINT", server.shutdown);
server.listen(port, () => {
  const address = server.address();
  if (address && typeof address === "object") {
    console.log("LineBeacon classroom preview is ready on port " + address.port);
  }
});
