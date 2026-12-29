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
      "COMPREHENSIVE-SYSTEM-AUDIT/**",
      "scripts/**",
      "var/**",
      "docs/**",
      "deploy/**",
      "prisma/**",
      "src/lib/sqliteInitSql.ts",
    ],
  },
  ...nextVitals,
  ...nextTs,
];

export default eslintConfig;
