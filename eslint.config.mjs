import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "out/**",
      "android/**",
      "ios/**",
      "node_modules/**",
      "public/**",
      "release/**",
      "backups/**",
      "data/**",
      ".cache/**",
      "src-tauri/**",
      "tmp/**",
      "dist/**",
    ],
  },
  ...nextVitals,
  ...nextTs,
];

export default eslintConfig;
