import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// Start the credentialed API connection while the entry script downloads.
function apiPreconnect(): Plugin {
  let origin: string | undefined;
  return {
    name: "api-preconnect",
    configResolved({ env }) {
      if (/^https?:\/\//i.test(env.VITE_API_BASE)) origin = new URL(env.VITE_API_BASE).origin;
    },
    transformIndexHtml() {
      if (!origin) return [];
      return [{ tag: "link", attrs: { rel: "preconnect", href: origin, crossorigin: "use-credentials" }, injectTo: "head-prepend" }];
    },
  };
}

export default defineConfig({
  plugins: [react(), apiPreconnect()],
  server: { port: 5173 },
  build: {
    target: "es2020",
    rollupOptions: {
      output: {
        manualChunks: {
          reactVendor: ["react", "react-dom", "react-router-dom"],
          queryVendor: ["@tanstack/react-query"],
          socketVendor: ["socket.io-client"],
        },
      },
    },
  },
});
