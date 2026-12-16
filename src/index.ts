import { serve } from "bun";
import { renderHelp } from "../scripts/help/renderHelp.ts";
import index from "./index.html";

const server = serve({
  routes: {
    "/help": Response.redirect("/help/"),
    "/help/*": async (req) => {
      const path = new URL(req.url).pathname.slice("/help/".length).replace(/(^|\/)$/, "$1index.html");
      const content = (await renderHelp()).get(path);
      return content === undefined
        ? new Response("Not found", { status: 404 })
        : new Response(content, { headers: { "content-type": Bun.file(path).type } });
    },
    // Serve index.html for all unmatched routes.
    "/*": index,
  },

  development: process.env.NODE_ENV !== "production" && {
    // Enable browser hot reloading in development
    hmr: true,

    // Echo console logs from the browser to the server
    console: true,
  },
});

console.log(`🚀 Server running at ${server.url}`);
