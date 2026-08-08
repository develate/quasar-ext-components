/**
 * Quasar App Extension install script
 * https://quasar.dev/app-extensions/development-guide/install-api
 */

import { defineInstallScript } from "#q-app";

// can be async
export default defineInstallScript(api => {
  // Components are copied into the host app (src/components/...) instead of being
  // imported from the extension: they are meant to be read, tweaked and owned by
  // the app. render() mirrors the folder structure of ./templates onto the app
  // root and asks before overwriting anything that already exists.
  api.render("./templates");

  api.onExitLog(
    'PopGesture was copied to "src/components/PopGesture".\n' +
      'BottomSheet was copied to "src/components/BottomSheet".\n' +
      'TabBar was copied to "src/components/TabBar".\n' +
      '  Use them with imports from "@/components/PopGesture", "@/components/BottomSheet"\n' +
      '  and "@/components/TabBar".\n' +
      '  The shared spring helper lives at "src/components/spring.ts"; BottomSheet and TabBar\n' +
      "  both import it, so keep it next to the component folders."
  );
});
