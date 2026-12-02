import { createApiHandler } from "./app.js";
import campaignApi from "./campaign-api.mjs";

export function createPlatformHandler({ statelessOAuth = false } = {}) {
  const legacyApi = createApiHandler({ statelessOAuth });
  return (req, res) => /^\/api\/v1(?:\/|\?|$)/.test(req.url ?? "")
    ? campaignApi(req, res) : legacyApi(req, res);
}

export default createPlatformHandler({ statelessOAuth: true });
