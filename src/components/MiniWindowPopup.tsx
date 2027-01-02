import React, { useCallback, useEffect, useRef, useState } from "react";
import { MotionConfig } from "motion/react";
import { DEFAULT_SETTINGS, realmDb } from "../db/realmDatabase";
import { AppSettings } from "../types/app";
import { MiniWindowAction, MiniWindowSnapshot } from "../utils/miniWindow";
import { MiniWindow } from "./MiniWindow";
import { MiniWindowPreviewOverlay } from "./MiniWindowPreviewOverlay";

export const MiniWindowPopup: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [snapshot, setSnapshot] = useState<MiniWindowSnapshot>({ open: false });
  const [themeReady, setThemeReady] = useState(false);
  const readySentRef = useRef(false);

  useEffect(() => {
    document.documentElement.classList.add("popup-transparent");
    document.body.classList.add("popup-transparent");
    return () => {
      document.documentElement.classList.remove("popup-transparent");
      document.body.classList.remove("popup-transparent");
    };
  }, []);

  useEffect(() => {
    let active = true;
    let hasOpenSnapshot = false;
    let lastSnapshotSyncKey = "";
    const retryTimers: number[] = [];

    const applyThemeAndLang = (dark: boolean, language?: "ar" | "en") => {
      const root = document.documentElement;
      if (dark) root.classList.add("dark");
      else root.classList.remove("dark");
      if (language) {
        root.lang = language;
        root.dir = language === "ar" ? "rtl" : "ltr";
      }
    };

    const acceptSnapshot = (nextSnapshot: MiniWindowSnapshot | null | undefined) => {
      if (!active || !nextSnapshot) return;
      if (nextSnapshot.open) {
        hasOpenSnapshot = true;
        const nextKey = `${nextSnapshot.phase}`;
        if (nextKey !== lastSnapshotSyncKey) {
          lastSnapshotSyncKey = nextKey;
          void realmDb
            .objects<AppSettings>("AppSettings")
            .then((list) => {
              if (!active || !list?.[0]) return;
              setSettings((prev) => ({
                ...DEFAULT_SETTINGS,
                ...list[0],
                theme: prev.theme,
              }));
            })
            .catch(() => {});
        }
      } else {
        hasOpenSnapshot = false;
        readySentRef.current = false;
        lastSnapshotSyncKey = "";
      }
      setSnapshot(nextSnapshot);
    };

    const pullActiveState = async () => {
      const pulled =
        (await window.fluxRealm?.getMiniWindowActiveState?.().catch(() => null)) ||
        (await window.fluxRealm?.getMiniWindowSnapshot?.().catch(() => null));
      if (!active) return false;
      if (pulled?.open) {
        acceptSnapshot(pulled);
        return true;
      }
      if (!hasOpenSnapshot && pulled) {
        acceptSnapshot(pulled);
      }
      return false;
    };

    const unsubTheme = window.fluxRealm?.onWindowThemeChanged?.((ev) => {
      if (!active) return;
      applyThemeAndLang(ev.dark, ev.language);
      setSettings((prev) => ({
        ...prev,
        theme: ev.dark ? "dark" : "light",
        language: ev.language ?? prev.language,
      }));
    });

    const unsubSnapshot = window.fluxRealm?.onMiniWindowSnapshot?.((nextSnapshot) => {
      acceptSnapshot(nextSnapshot || { open: false });
    });

    const boot = async () => {
      try {
        const [themeInfo, settingsList, initialSnapshot] = await Promise.all([
          window.fluxRealm?.getWindowTheme?.().catch(() => null),
          realmDb.objects<AppSettings>("AppSettings").catch(() => []),
          window.fluxRealm?.getMiniWindowActiveState?.().catch(() => null) ||
            window.fluxRealm?.getMiniWindowSnapshot?.().catch(() => null),
        ]);
        if (!active) return;

        const merged = settingsList?.[0]
          ? { ...DEFAULT_SETTINGS, ...settingsList[0] }
          : DEFAULT_SETTINGS;
        const resolvedDark = themeInfo ? themeInfo.dark : merged.theme === "dark";
        const resolvedSettings: AppSettings = {
          ...merged,
          theme: resolvedDark ? "dark" : "light",
        };
        setSettings(resolvedSettings);
        applyThemeAndLang(resolvedDark, resolvedSettings.language);
        setThemeReady(true);

        if (initialSnapshot?.open) {
          acceptSnapshot(initialSnapshot);
          return;
        }
        if (!hasOpenSnapshot && initialSnapshot) {
          acceptSnapshot(initialSnapshot);
        }

        if (!hasOpenSnapshot) {
          window.fluxRealm?.sendMiniWindowAction?.({ type: "requestSync" }).catch(() => {});
          for (const delay of [120, 350]) {
            const tid = window.setTimeout(() => {
              if (!active || hasOpenSnapshot) return;
              void pullActiveState();
            }, delay);
            retryTimers.push(tid);
          }
        }
      } catch {
        if (active) setThemeReady(true);
      }
    };

    void boot();

    return () => {
      active = false;
      for (const tid of retryTimers) {
        window.clearTimeout(tid);
      }
      unsubTheme?.();
      unsubSnapshot?.();
    };
  }, []);

  useEffect(() => {
    if (!snapshot.open || !themeReady) {
      if (!snapshot.open) {
        readySentRef.current = false;
      }
      return;
    }
    if (!readySentRef.current) {
      let cancelled = false;
      const rafId = window.requestAnimationFrame(() => {
        if (cancelled || readySentRef.current) return;
        readySentRef.current = true;
        window.fluxRealm?.readyMiniWindow?.().catch(() => {});
      });
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(rafId);
      };
    }
  }, [snapshot.open, themeReady]);

  const handleAction = useCallback((action: MiniWindowAction) => {
    window.fluxRealm?.sendMiniWindowAction?.(action).catch(() => {});
  }, []);

  if (!window.fluxRealm?.getMiniWindowSnapshot) {
    if (!themeReady) return null;
    return (
      <MotionConfig reducedMotion="user">
        <MiniWindowPreviewOverlay
          locale={settings.language}
          settings={settings}
          isOpen={true}
          standalonePage
        />
      </MotionConfig>
    );
  }

  if (!snapshot.open || !themeReady) {
    return <div className="pointer-events-none w-0 h-0 overflow-hidden" aria-hidden="true" />;
  }

  return (
    <MotionConfig reducedMotion="user">
      <div
        dir="ltr"
        className="fixed inset-0 w-full h-full pointer-events-none flex flex-col justify-end bg-transparent p-0 m-0 overflow-hidden"
      >
        <MiniWindow
          locale={settings.language}
          settings={settings}
          snapshot={snapshot}
          standalone
          onAction={handleAction}
        />
      </div>
    </MotionConfig>
  );
};
