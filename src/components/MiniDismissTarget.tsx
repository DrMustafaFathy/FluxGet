import React, { useEffect, useState } from "react";
import { X } from "lucide-react";

export const MiniDismissTarget: React.FC = () => {
  const [inRange, setInRange] = useState(false);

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
    const unsub = window.fluxRealm?.onMiniDismissTargetState?.((payload) => {
      if (!active) return;
      setInRange(Boolean(payload?.inRange));
    });

    window.fluxRealm
      ?.getMiniDismissTargetState?.()
      .then((res) => {
        if (active && res) {
          setInRange(Boolean(res.inRange));
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  return (
    <div
      dir="ltr"
      aria-hidden="true"
      className="fixed inset-0 w-full h-full flex items-center justify-center bg-transparent pointer-events-none select-none overflow-visible"
    >
      <div
        style={{
          width: 48,
          height: 48,
          borderRadius: 9999,
          backgroundColor: inRange ? "#EF4444" : "rgba(24, 24, 27, 0.96)",
          border: inRange
            ? "1.5px solid rgba(255, 255, 255, 0.55)"
            : "1px solid rgba(255, 255, 255, 0.2)",
          transform: inRange ? "scale(1.15)" : "scale(1)",
          boxShadow: "none",
          transition:
            "transform 150ms cubic-bezier(0.16, 1, 0.3, 1), background-color 150ms ease, border-color 150ms ease",
        }}
        className="flex items-center justify-center shrink-0"
      >
        <X className="w-5 h-5 text-white" strokeWidth={2.25} />
      </div>
    </div>
  );
};
