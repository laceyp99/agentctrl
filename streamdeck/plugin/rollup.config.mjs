import commonjs from "@rollup/plugin-commonjs";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";

export default {
  input: "src/plugin.ts",
  output: {
    file: "../com.patrick.agentctrl.sdPlugin/bin/plugin.js",
    format: "cjs",
    inlineDynamicImports: true,
    sourcemap: true,
  },
  plugins: [
    typescript(),
    nodeResolve({ browser: false, exportConditions: ["node"], preferBuiltins: true }),
    commonjs({ ignoreDynamicRequires: true }),
    {
      name: "commonjs-package",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "package.json", source: "{\"type\":\"commonjs\"}\n" });
      },
    },
  ],
};
