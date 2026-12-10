import { fileURLToPath } from "node:url";
import { createServer } from "../../wao-web/node_modules/vite/dist/node/index.js";

export async function startWorkspaceDevServer(online) {
  const web = fileURLToPath(new URL("../../wao-web/", import.meta.url));
  const workspace = fileURLToPath(new URL("../../", import.meta.url));
  const host = "127.0.0.1";
  const port = 1430;
  process.env.WAO_BUNDLED_WORKSPACE = "1";
  process.env.VITE_WAO_DESKTOP_DEV_ONLINE = online ? "1" : "0";

  const server = await createServer({
    root: web,
    clearScreen: false,
    server: {
      host,
      port,
      strictPort: true,
      // Relative routes still use Tauri. Only HMR connects from the webview to Vite.
      ws: { protocol: "ws", host, clientPort: port },
      fs: {
        allow: [web, `${workspace}wao-client/src`, `${workspace}wao-client/node_modules`],
      },
    },
  });
  try {
    await server.listen();
  } catch (error) {
    await server.close();
    throw error;
  }
  server.printUrls();
  return server;
}
