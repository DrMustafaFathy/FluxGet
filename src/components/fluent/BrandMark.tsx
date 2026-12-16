import React, { useId } from "react";

export type BrandMarkVariant = "brand" | "slate" | "dark" | "glyph";

interface BrandMarkProps {
  size?: number;
  variant?: BrandMarkVariant;
  className?: string;
  style?: React.CSSProperties;
}

export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 24,
  variant = "brand",
  className = "",
  style,
}) => {
  const uid = useId().replace(/:/g, "");
  const gradId = `fluxget-bg-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={style}
      aria-hidden="true"
    >
      {variant === "brand" && (
        <>
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#6366F1" />
              <stop offset="100%" stopColor="#4F46E5" />
            </linearGradient>
          </defs>
          <rect width="24" height="24" rx="5.5" fill={`url(#${gradId})`} />
        </>
      )}
      {(variant === "dark" || variant === "slate") && (
        <rect
          x="0.5"
          y="0.5"
          width="23"
          height="23"
          rx="5.2"
          fill="#1E293B"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="1"
        />
      )}
      <path
        d="M6.2 8.3C6.2 6.81 7.41 5.6 8.9 5.6H16.4C16.4 7.35 15.05 8.4 13.2 8.4H9.1C7.6 8.4 6.65 9.15 6.2 10.5V8.3Z"
        fill="#F8FAFC"
      />
      <path
        d="M6.2 12.2C6.2 10.8 7.35 9.8 8.8 9.8H13.1C13.1 11.4 11.9 12.4 10.3 12.4H8.9V15.2C8.9 16.85 7.75 17.9 6.2 18.2V12.2Z"
        fill="#F8FAFC"
      />
      <path d="M13.4 11.6H16V15H17.8L14.7 18.2L11.6 15H13.4V11.6Z" fill="#22D3EE" />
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
      <BrandMark size={size ?? (compact ? 26 : 30)} variant="brand" className="shrink-0 drop-shadow-xs" />
    )}
    {showWordmark && (
      <span
        className={`${
          compact ? "text-[14.5px]" : "text-[15px]"
        } font-bold tracking-tight text-[var(--fl-text)] whitespace-nowrap`}
      >
        Flux<span className="text-[var(--fl-accent)]">Get</span>
      </span>
    )}
  </span>
);
