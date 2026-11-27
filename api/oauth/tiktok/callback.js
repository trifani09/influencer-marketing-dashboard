let apiHandlerPromise;

export default async function vercelHandler(req, res) {
  apiHandlerPromise ??= import("../../../backend/vercel-handler.js").then(
    (module) => module.default,
  );
  const apiHandler = await apiHandlerPromise;
  return apiHandler(req, res);
}
