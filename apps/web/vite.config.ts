import { build, defineConfig, type Plugin } from "vite";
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

// Classic service workers cannot dynamically import the app's chunks. Bundle
// the alert reader separately so it runs offline without loading the UI.
function pushReader(): Plugin {
  return {
    name: "push-reader",
    apply: "build",
    async generateBundle() {
      const result = await build({
        configFile: false, publicDir: false,
        build: {
          write: false, target: "es2020",
          lib: { entry: "src/lib/pushWorker.ts", name: "InTouchPush", formats: ["iife"] },
          rollupOptions: { output: { inlineDynamicImports: true } },
        },
      });
      const bundle = Array.isArray(result) ? result[0] : result;
      if (!("output" in bundle) || bundle.output.length !== 1 || bundle.output[0].type !== "chunk") {
        throw new Error("Expected one standalone push reader");
      }
      this.emitFile({ type: "asset", fileName: "push-crypto.js", source: bundle.output[0].code });
    },
  };
}

export default defineConfig({
  plugins: [react(), apiPreconnect(), pushReader()],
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
