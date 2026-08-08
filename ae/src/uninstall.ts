/**
 * Quasar App Extension uninstall script
 * https://quasar.dev/app-extensions/development-guide/uninstall-api
 */

import { defineUninstallScript } from "#q-app";

// can be async
export default defineUninstallScript(api => {
  // Mirrors what install.ts rendered. Local edits to these files are lost, so the
  // whole folders go - not the individual files.
  api.removePath("src/components/PopGesture");
  api.removePath("src/components/BottomSheet");
  api.removePath("src/components/TabBar");
  // Shared by BottomSheet and TabBar, so it sits beside the folders rather than in one
  // of them and has to be removed on its own.
  api.removePath("src/components/spring.ts");
});
