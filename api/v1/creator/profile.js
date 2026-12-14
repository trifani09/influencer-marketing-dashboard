let campaignApiPromise;

export default async function creatorProfileHandler(req, res) {
  campaignApiPromise ??= import("../../../backend/campaign-api.mjs").then(
    (module) => module.default,
  );
  const campaignApi = await campaignApiPromise;
  return campaignApi(req, res);
}
