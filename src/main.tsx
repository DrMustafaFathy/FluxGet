import { createRoot } from "react-dom/client";
import "@fontsource/outfit/600.css";
import "@fontsource/outfit/700.css";
import "@fontsource/readex-pro/600.css";
import "@fontsource/readex-pro/700.css";
import "@fontsource/geist/400.css";
import "@fontsource/geist/500.css";
import "@fontsource/geist/600.css";
import "@fontsource/ibm-plex-sans-arabic/400.css";
import "@fontsource/ibm-plex-sans-arabic/500.css";
import "@fontsource/ibm-plex-sans-arabic/600.css";
import "@fontsource/ibm-plex-sans-arabic/700.css";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "@fontsource/geist-mono/600.css";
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
