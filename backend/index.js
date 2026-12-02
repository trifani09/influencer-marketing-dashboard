import { createServer } from "node:http";
import { createPlatformHandler } from "./vercel-handler.js";

const port = Number(process.env.PORT || 3001);
const server = createServer(createPlatformHandler());
server.listen(port, () =>
  console.log(`Platform API listening on http://localhost:${port}`),
);
