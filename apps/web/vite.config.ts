import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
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

// Derive the offline login shell from the finished build. Follow static
// imports only, so opening the app never downloads every route or its data.
function offlineShell(): Plugin {
  return {
    name: "offline-login-shell",
    apply: "build",
    enforce: "post",
    async generateBundle(_, bundle) {
      const files = new Set<string>();
      function include(name: string) {
        if (files.has(name)) return;
        const item = bundle[name];
        if (!item || !/^assets\/[\w.-]+-[\w-]{8,}\.(js|css)$/.test(name)) {
          throw new Error(`Unexpected app shell dependency ${name}`);
        }
        files.add(name);
        if (item.type === "chunk") {
          item.imports.forEach(include);
          item.viteMetadata?.importedCss.forEach(include);
        }
      }
      const chunks = Object.values(bundle).filter((file) => file.type === "chunk");
      const entry = chunks.find((chunk) => chunk.isEntry && chunk.name === "index");
      const login = chunks.find((chunk) => chunk.name === "LoginPage");
      const landing = chunks.find((chunk) => chunk.name === "LandingPage");
      if (!entry || !login || !landing) throw new Error("Missing app, login or landing entry");
      include(entry.fileName);
      include(login.fileName);
      include(landing.fileName);
      const vitals = chunks.find((chunk) => chunk.name === "web-vitals");
      if (vitals) include(vitals.fileName);
      if (![...files].some((file) => file.endsWith(".css"))) throw new Error("Missing app styles");

      const paths = [...files].sort().map((file) => `/${file}`);
      const revision = createHash("sha256").update(JSON.stringify(paths)).digest("hex").slice(0, 16);
      const source = await readFile(new URL("./public/sw.js", import.meta.url), "utf8");
      const marker = 'const STARTUP = { revision: "dev", files: [] };';
      if (!source.includes(marker)) throw new Error("Missing service worker startup manifest");
      this.emitFile({
        type: "asset", fileName: "sw.js",
        source: source.replace(marker, `const STARTUP = ${JSON.stringify({ revision, files: paths })};`),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), apiPreconnect(), pushReader(), offlineShell()],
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
