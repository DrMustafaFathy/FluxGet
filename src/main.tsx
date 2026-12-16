import { createRoot } from "react-dom/client";
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/ibm-plex-sans-arabic/400.css";
import "@fontsource/ibm-plex-sans-arabic/500.css";
import "@fontsource/ibm-plex-sans-arabic/600.css";
import "@fontsource/ibm-plex-sans-arabic/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import App from "./App.tsx";
import { ExtensionHelperPopup } from "./components/ExtensionHelperPopup";
import { InstallerApp } from "./components/InstallerApp";
import { MiniDismissTarget } from "./components/MiniDismissTarget";
import { MiniWindowPopup } from "./components/MiniWindowPopup";
import { TelemetryPopup } from "./components/fluent/TelemetryPopup";
import { initDesktopBridge } from "./bridge/tauriAdapter";
import "./index.css";

const searchParams =
  typeof window !== "undefined"
    ? new URLSearchParams(window.location.search)
    : new URLSearchParams();
const isInstallerMode = searchParams.get("installer") === "1";
const popupMode = searchParams.get("popup");
const isMiniPopup = popupMode === "mini";
const isMiniDismissPopup = popupMode === "mini-dismiss";
const isTelemetryPopup = popupMode === "telemetry";
const isExtHelperPopup = popupMode === "ext-helper";

if (isInstallerMode) {
  createRoot(document.getElementById("root")!).render(<InstallerApp />);
} else {
  initDesktopBridge()
    .catch(() => {})
    .finally(() => {
      createRoot(document.getElementById("root")!).render(
        isExtHelperPopup ? (
          <ExtensionHelperPopup />
        ) : isMiniDismissPopup ? (
          <MiniDismissTarget />
        ) : isMiniPopup ? (
          <MiniWindowPopup />
        ) : isTelemetryPopup ? (
          <TelemetryPopup />
        ) : (
          <App />
        )
      );
    });
}
