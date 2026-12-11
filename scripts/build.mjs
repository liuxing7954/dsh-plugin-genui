import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const buildServerFlag = args.has("--server");
const buildClientFlag = args.has("--client");
const buildBoth = !buildServerFlag && !buildClientFlag;

const COMPAT_PLUGIN = {
  name: "dsh-genui-compat",
  setup(pluginBuild) {
    const rnWeb = path.join(ROOT, "src/client/compat/rn-web.tsx");
    const paseoShim = path.join(ROOT, "src/client/compat/paseo-shim.tsx");

    pluginBuild.onResolve({ filter: /^react-native$/ }, () => ({ path: rnWeb }));
    pluginBuild.onResolve({ filter: /^@getpaseo\/plugin(?:\/.*)?$/ }, () => ({ path: paseoShim }));
  },
};

const DSH_STATIC_EXTERNALS = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/cordis",
  "zod",
  "@deepseek-ai/dsh-client-store",
  "@deepseek-ai/dsh-client-ui-slots",
  "@deepseek-ai/dsh-client-ui-primitives",
];

async function buildServer() {
  await mkdir(path.join(ROOT, "dist"), { recursive: true });
  await build({
    entryPoints: [path.join(ROOT, "src/dsh/server.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: path.join(ROOT, "dist/server.js"),
    external: ["@deepseek-ai/cordis", "node:*"],
    sourcemap: false,
    logLevel: "info",
  });
}

async function buildClient() {
  await mkdir(path.join(ROOT, "dist"), { recursive: true });
  const result = await build({
    entryPoints: [path.join(ROOT, "src/dsh/client.tsx")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "cjs",
    target: "es2022",
    jsx: "automatic",
    external: DSH_STATIC_EXTERNALS,
    plugins: [COMPAT_PLUGIN],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
    },
    sourcemap: false,
    logLevel: "info",
  });

  const output = result.outputFiles[0];
  if (!output) {
    throw new Error("esbuild produced no output for client bundle");
  }

  // Strip leading "use strict"; so we can place it as the first statement inside factory.
  const body = output.text.replace(/^"use strict";\r?\n?/, "");
  const wrapped = [
    "// Generated from src/ by scripts/build.mjs. Do not edit.",
    "(() => {",
    '  const __GENUI_MODULE_URL__ = typeof document !== "undefined" ? document.currentScript?.src : undefined;',
    '  window.__ModuleLoader__.load({',
    '    id: "@liuxing7954/dsh-plugin-genui",',
    "    factory: (require) => {",
    '      "use strict";',
    "      const module = { exports: {} };",
    "      const exports = module.exports;",
    body,
    "      return module.exports;",
    "    },",
    "  });",
    "})();",
    "",
  ].join("\n");

  await writeFile(path.join(ROOT, "dist/client.js"), wrapped, "utf8");
}

if (buildBoth || buildServerFlag) {
  await buildServer();
}
if (buildBoth || buildClientFlag) {
  await buildClient();
}
