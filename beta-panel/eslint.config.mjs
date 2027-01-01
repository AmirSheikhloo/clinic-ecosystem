import tsParser from "@typescript-eslint/parser";
import nextVitals from "eslint-config-next/core-web-vitals";

/** @type {import("eslint").Linter.Config[]} */
const eslintConfig = [...nextVitals, {files:["**/*.d.cts"], languageOptions:{parser:tsParser}}];

export default eslintConfig;
