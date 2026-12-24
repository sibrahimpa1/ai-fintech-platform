import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";
const contentPolicy: Plugin = {
  name: "content-policy",
  transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: POLICY }, injectTo: "head-prepend" }],
};

/** The normal app never reaches src/demo. Without this its data files would still be copied along. */
const withoutDemo: Plugin = {
  name: "without-demo",
  load: (id) => (id.endsWith("/src/demo/index.ts") ? "export {}" : null),
};

/** `--mode demo` builds the static demo: the same app with its server replaced by src/demo. */
export default defineConfig(({ mode, command }) => {
  const demo = mode === "demo";
  return {
    base: demo ? "/ai-fintech-platform/" : "/",
    define: { __DEMO__: JSON.stringify(demo) },
    plugins: [react(), tailwindcss(), ...(!demo ? [withoutDemo] : command === "build" ? [contentPolicy] : [])],
    build: demo ? { outDir: "dist-demo", assetsInlineLimit: 0 } : {},
    server: {
      port: 5173,
      proxy: demo ? undefined : { "/api": process.env.API_URL ?? "http://127.0.0.1:8000" },
    },
  };
});
