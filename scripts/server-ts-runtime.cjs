const { readFileSync } = require("node:fs");
const { registerHooks } = require("node:module");
const { fileURLToPath } = require("node:url");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");

function registerServerTsRuntime(mocks = {}) {
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (mocks[specifier]) return nextResolve(mocks[specifier], context);
      if (specifier === "server-only") return nextResolve("node:assert", context);
      if (specifier.startsWith("@/")) return nextResolve(path.join(root, specifier.slice(2) + ".ts"), context);
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith("file:") && url.endsWith(".ts")) {
        const file = fileURLToPath(url);
        if (file.startsWith(root + path.sep) && !file.includes(path.sep + "node_modules" + path.sep)) {
          const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
          });
          return { format: "commonjs", source: outputText, shortCircuit: true };
        }
      }
      return nextLoad(url, context);
    },
  });
}

module.exports = { registerServerTsRuntime };
