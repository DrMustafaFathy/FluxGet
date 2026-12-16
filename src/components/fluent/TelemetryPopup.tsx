import React, { useCallback, useEffect, useRef, useState } from "react";
import { MotionConfig } from "motion/react";
import { Locale, TelemetryPopupSnapshot } from "../../types/app";
import { TelemetryWidget } from "./TelemetryWidget";

const EMPTY_SNAPSHOT: TelemetryPopupSnapshot = {
  open: false,
  locale: "ar",
  theme: "light",
  wingSide: "left",
  tasks: [],
  ifaceSeries: [],
  dataUsage: {
    todayBytes: 0,
    monthBytes: 0,
    todayNetworks: [],
    monthNetworks: [],
  },
};

export const TelemetryPopup: React.FC = () => {
  const [snapshot, setSnapshot] = useState<TelemetryPopupSnapshot>(EMPTY_SNAPSHOT);
  const [wingSide, setWingSide] = useState<"left" | "right">("left");
  const [readyState, setReadyState] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const readySentRef = useRef(false);
  const lastReportedHeightRef = useRef(0);

  const applyThemeAndLang = useCallback((dark: boolean, language?: Locale) => {
    const root = document.documentElement;
    if (dark) root.classList.add("dark");
    else root.classList.remove("dark");
    if (language) {
      root.lang = language;
      root.dir = language === "ar" ? "rtl" : "ltr";
    }
  }, []);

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

    const acceptSnapshot = (next: TelemetryPopupSnapshot | null | undefined) => {
      if (!active || !next) return;
      applyThemeAndLang(next.theme === "dark", next.locale);
      if (next.wingSide === "left" || next.wingSide === "right") {
        setWingSide(next.wingSide);
      }
      if (!next.open) {
        readySentRef.current = false;
        lastReportedHeightRef.current = 0;
      }
      setSnapshot(next);
    };

    const unsubTheme = window.fluxRealm?.onWindowThemeChanged?.((ev) => {
      if (!active) return;
      applyThemeAndLang(ev.dark, ev.language);
      setSnapshot((prev) => ({
        ...prev,
        theme: ev.dark ? "dark" : "light",
        locale: ev.language ?? prev.locale,
      }));
    });

    const unsubSnapshot = window.fluxRealm?.onTelemetryWindowSnapshot?.((next) => {
      acceptSnapshot(next);
    });

    const unsubSide = window.fluxRealm?.onTelemetrySideChanged?.((ev) => {
      if (!active) return;
      if (ev?.side === "left" || ev?.side === "right") {
        setWingSide(ev.side);
      }
      lastReportedHeightRef.current = 0;
      window.requestAnimationFrame(() => {
        if (!active || !containerRef.current) return;
        const h = Math.ceil(containerRef.current.getBoundingClientRect().height);
        if (h > 100) {
          lastReportedHeightRef.current = h;
          window.fluxRealm?.telemetryWindowResize?.(h).catch(() => {});
        }
      });
    });

    const boot = async () => {
      try {
        const [themeInfo, initialSnapshot] = await Promise.all([
          window.fluxRealm?.getWindowTheme?.().catch(() => null),
          window.fluxRealm?.getTelemetryWindowSnapshot?.().catch(() => null),
        ]);
        if (!active) return;
        if (initialSnapshot) {
          acceptSnapshot(initialSnapshot);
        } else if (themeInfo) {
          applyThemeAndLang(themeInfo.dark);
        }
      } finally {
        if (active) setReadyState(true);
      }
    };

    void boot();

    return () => {
      active = false;
      unsubTheme?.();
      unsubSnapshot?.();
      unsubSide?.();
    };
  }, [applyThemeAndLang]);

  // Allow Escape inside the popup window to dismiss telemetry cleanly
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        window.fluxRealm?.sendTelemetryWindowAction?.({ type: "close" }).catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Measure actual widget height so the OS window hugs it tightly when Usage accordion toggles
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !snapshot.open || !readyState) return;

    let rafId = 0;
    const reportSize = () => {
      const target = containerRef.current;
      if (!target) return;
      const h = Math.ceil(target.getBoundingClientRect().height);
      if (h > 100 && Math.abs(h - lastReportedHeightRef.current) >= 1) {
        lastReportedHeightRef.current = h;
        window.fluxRealm?.telemetryWindowResize?.(h).catch(() => {});
      }
    };

    reportSize();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        if (rafId) window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(reportSize);
      });
      ro.observe(el);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [snapshot.open, readyState]);

  useEffect(() => {
    if (!snapshot.open || !readyState) {
      if (!snapshot.open) readySentRef.current = false;
      return;
    }
    if (!readySentRef.current) {
      let cancelled = false;
      const rafId = window.requestAnimationFrame(() => {
        if (cancelled || readySentRef.current) return;
        readySentRef.current = true;
        const h = containerRef.current
          ? Math.ceil(containerRef.current.getBoundingClientRect().height)
          : 0;
        if (h > 100) {
          lastReportedHeightRef.current = h;
          window.fluxRealm?.telemetryWindowResize?.(h).catch(() => {});
        }
        window.fluxRealm?.telemetryWindowReady?.().catch(() => {});
      });
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(rafId);
      };
    }
  }, [snapshot.open, readyState]);

  if (!snapshot.open || !readyState) {
    return <div className="pointer-events-none w-0 h-0 overflow-hidden" aria-hidden="true" />;
  }

  return (
    <MotionConfig reducedMotion="user">
      <div
        dir={snapshot.locale === "ar" ? "rtl" : "ltr"}
        className="w-screen h-screen overflow-hidden bg-transparent flex flex-col justify-start"
      >
        <div
          ref={containerRef}
          className="w-full box-border shrink-0 flex flex-col"
        >
          <TelemetryWidget
            locale={snapshot.locale}
            tasks={snapshot.tasks}
            ifaceSeries={snapshot.ifaceSeries}
            dataUsage={snapshot.dataUsage}
            onResetDataUsage={() => {
              window.fluxRealm
                ?.sendTelemetryWindowAction?.({ type: "resetDataUsage" })
                .catch(() => {});
            }}
            onClose={() => {
              window.fluxRealm
                ?.sendTelemetryWindowAction?.({ type: "close" })
                .catch(() => {});
            }}
            onOpenNetworks={() => {
              window.fluxRealm
                ?.sendTelemetryWindowAction?.({ type: "openNetworks" })
                .catch(() => {});
            }}
            mode="floating"
            wingSide={wingSide}
          />
        </div>
      </div>
    </MotionConfig>
  );
};
