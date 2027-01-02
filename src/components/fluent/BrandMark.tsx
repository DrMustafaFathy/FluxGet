import React from "react";

export type BrandMarkVariant = "brand" | "slate" | "dark" | "glyph";

interface BrandMarkProps {
  size?: number;
  variant?: BrandMarkVariant;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * FluxGet refined app icon (Cobalt #2563EB squircle + white open tray + emerald #4EDEA3 arrow).
 * Sourced from /fluxget_app_icon_refined.svg (108x108 adaptive-ready geometry).
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 24,
  variant = "brand",
  className = "",
  style,
}) => {
  const showCobaltBg = variant === "brand";
  const showDarkBg = variant === "dark" || variant === "slate";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 108 108"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={style}
      aria-hidden="true"
    >
      {showCobaltBg && <rect width="108" height="108" rx="24" fill="#2563EB" />}
      {showDarkBg && (
        <rect
          x="2"
          y="2"
          width="104"
          height="104"
          rx="23"
          fill="#1A1B23"
          stroke="#46464E"
          strokeWidth="4"
        />
      )}
      <path
        d="M39 37H37C31.4772 37 27 41.4772 27 47V70C27 75.5228 31.4772 80 37 80H71C76.5228 80 81 75.5228 81 70V47C81 41.4772 76.5228 37 71 37H69"
        stroke="#FFFFFF"
        strokeWidth="7.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M54 25V63M54 63L41.5 50.5M54 63L66.5 50.5"
        stroke="#4EDEA3"
        strokeWidth="8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const BrandLockup: React.FC<{
  size?: number;
  showWordmark?: boolean;
  showIcon?: boolean;
  compact?: boolean;
}> = ({ size, showWordmark = true, showIcon = true, compact = false }) => (
  <span className="inline-flex items-center gap-2.5 shrink-0 select-none">
    {showIcon && (
      <BrandMark size={size ?? (compact ? 26 : 30)} variant="brand" className="shrink-0" />
    )}
    {showWordmark && (
      <span
        className={`${
          compact ? "text-[14.5px]" : "text-[15px]"
        } font-display font-bold tracking-tight text-[var(--fl-text)] whitespace-nowrap`}
      >
        FluxGet
      </span>
    )}
  </span>
);
