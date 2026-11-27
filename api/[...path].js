let apiHandlerPromise;

export default async function vercelHandler(req, res) {
  apiHandlerPromise ??= import("../backend/app.js").then(({ createApiHandler }) =>
    createApiHandler({ statelessOAuth: true }),
  );
  const apiHandler = await apiHandlerPromise;
  return apiHandler(req, res);
}
