import { defineConfig } from "oxfmt";

export default defineConfig({
  $schema: "./node_modules/oxfmt/configuration_schema.json",

  ignorePatterns: [
    "**/node_modules/",
    "/ae/src/templates/",
    // Rendered into the playground by the install script - keep it byte-identical
    // to the template so `pnpm cycle` never shows up as a diff.
    "/playground/src/components/PopGesture/",
    "/playground/src/components/BottomSheet/",
    "/playground/src/components/TabBar/",
    "/playground/src/components/spring.ts",
    "/playground/dist/",
    "/playground/quasar.config.*.temporary.compiled*",
    "/playground/.quasar/",
    "/playground/src-cordova/",
    "/playground/src-capacitor/",
    "/playground/src/router/typed-router.d.ts"
  ],

  printWidth: 80,
  arrowParens: "avoid",
  bracketSpacing: true,
  bracketSameLine: false,
  htmlWhitespaceSensitivity: "strict",
  semi: true,
  singleQuote: false,
  quoteProps: "as-needed",
  trailingComma: "none",
  useTabs: false,
  vueIndentScriptAndStyle: false
});
