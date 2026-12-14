let campaignApiPromise;

export default async function authMeHandler(req, res) {
  campaignApiPromise ??= import("../../../backend/campaign-api.mjs").then(
    (module) => module.default,
  );
  const campaignApi = await campaignApiPromise;
  return campaignApi(req, res);
}
