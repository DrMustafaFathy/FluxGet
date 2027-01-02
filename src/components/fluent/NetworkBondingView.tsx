import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cable,
  Check,
  CheckCircle2,
  Globe,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Usb,
  Wifi,
} from "lucide-react";
import {
  fetchNetworkInterfaces,
  parseEnabledInterfaceIps,
  parseInterfaceBandwidthLimits,
} from "../../engine/downloadEngine";
import {
  AppSettings,
  DataUsageSummary,
  Locale,
  NetworkInterfaceInfo,
  NetworkInterfaceType,
} from "../../types/app";
import { formatBytes, formatSpeed } from "../../utils/formatters";
import { getStableNetworkColor, type SparkSeries } from "./FluentTransfers";
import { SmoothTelemetryChart, type BezierSeries } from "./SmoothTelemetryChart";

interface NetworkBondingViewProps {
  locale: Locale;
  settings: AppSettings;
  ifaceSeries: SparkSeries[];
  dataUsage: DataUsageSummary;
  onApplySettings: (updated: AppSettings) => void;
  onResetDataUsage: () => void;
}

function AdapterIcon({ type }: { type: NetworkInterfaceType }) {
  if (type === "wifi") return <Wifi size={16} className="text-[var(--cp-primary)]" />;
  if (type === "usb") return <Usb size={16} className="text-[var(--cp-secondary)]" />;
  if (type === "ethernet") return <Cable size={16} className="text-[var(--cp-secondary)]" />;
  return <Globe size={16} className="text-[var(--cp-on-surface-variant)]" />;
}

export const NetworkBondingView: React.FC<NetworkBondingViewProps> = ({
  locale,
  settings,
  ifaceSeries,
  dataUsage,
  onApplySettings,
  onResetDataUsage,
}) => {
  const isAr = locale === "ar";
  const [interfaces, setInterfaces] = useState<NetworkInterfaceInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [multiWanEnabled, setMultiWanEnabled] = useState(Boolean(settings.multiWanEnabled));
  const [selectedIps, setSelectedIps] = useState<string[]>(() =>
    parseEnabledInterfaceIps(settings)
  );
  const [ifaceLimits, setIfaceLimits] = useState<Record<string, number>>(() =>
    parseInterfaceBandwidthLimits(settings.interfaceBandwidthLimitsJson)
  );
  const [dualNetStatus, setDualNetStatus] = useState<{
    supported: boolean;
    isFixed: boolean;
  } | null>(null);
  const isDualNetPreview =
    typeof window !== "undefined" && !window.fluxRealm?.checkSimultaneousConnections;
  const [fixingDualNet, setFixingDualNet] = useState(false);
  const [dualNetError, setDualNetError] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);
  const mountedRef = useRef(true);
  const settingsRef = useRef(settings);
  const latestEnabledRef = useRef(multiWanEnabled);
  const latestIpsRef = useRef(selectedIps);
  const latestLimitsRef = useRef(ifaceLimits);
  const limitTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const lastAppliedSigRef = useRef<string>("");

  settingsRef.current = settings;
  latestEnabledRef.current = multiWanEnabled;
  latestIpsRef.current = selectedIps;
  latestLimitsRef.current = ifaceLimits;

  const buildCleanLimits = useCallback((limits: Record<string, number>) => {
    const cleanLimits: Record<string, number> = {};
    for (const [ip, val] of Object.entries(limits)) {
      const n = Math.max(0, Math.floor(Number(val) || 0));
      if (n > 0) cleanLimits[ip] = n;
    }
    return cleanLimits;
  }, []);

  const showSavedNotice = useCallback(() => {
    if (!mountedRef.current) return;
    setSavedNotice(true);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => {
      savedTimerRef.current = null;
      if (mountedRef.current) setSavedNotice(false);
    }, 1800);
  }, []);

  const commitSettings = useCallback(
    (nextEnabled: boolean, nextIps: string[], nextLimits: Record<string, number>) => {
      const cleanLimits = buildCleanLimits(nextLimits);
      const effectiveEnabled = nextEnabled && nextIps.length > 0;
      const ipsJson = JSON.stringify(nextIps);
      const limitsJson = JSON.stringify(cleanLimits);
      lastAppliedSigRef.current = `${effectiveEnabled}|${ipsJson}|${limitsJson}`;
      onApplySettings({
        ...settingsRef.current,
        multiWanEnabled: effectiveEnabled,
        enabledInterfaceIpsJson: ipsJson,
        interfaceBandwidthLimitsJson: limitsJson,
      });
      showSavedNotice();
    },
    [buildCleanLimits, onApplySettings, showSavedNotice]
  );

  const flushLimitSave = useCallback(() => {
    if (limitTimerRef.current !== null) {
      window.clearTimeout(limitTimerRef.current);
      limitTimerRef.current = null;
      commitSettings(latestEnabledRef.current, latestIpsRef.current, latestLimitsRef.current);
    }
  }, [commitSettings]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      if (limitTimerRef.current !== null) {
        window.clearTimeout(limitTimerRef.current);
        limitTimerRef.current = null;
        const cleanLimits = buildCleanLimits(latestLimitsRef.current);
        const ipsJson = JSON.stringify(latestIpsRef.current);
        const limitsJson = JSON.stringify(cleanLimits);
        onApplySettings({
          ...settingsRef.current,
          multiWanEnabled: latestEnabledRef.current && latestIpsRef.current.length > 0,
          enabledInterfaceIpsJson: ipsJson,
          interfaceBandwidthLimitsJson: limitsJson,
        });
      }
    };
  }, [buildCleanLimits, onApplySettings]);

  const loadInterfaces = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchNetworkInterfaces();
      if (!mountedRef.current) return;
      setInterfaces(list);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  const checkDualNetStatus = useCallback(async () => {
    if (!window.fluxRealm?.checkSimultaneousConnections) {
      if (mountedRef.current) setDualNetStatus(null);
      return;
    }
    try {
      const res = await window.fluxRealm.checkSimultaneousConnections();
      if (!mountedRef.current) return;
      setDualNetStatus({
        supported: Boolean(res?.supported),
        isFixed: Boolean(res?.isFixed),
      });
    } catch {
      if (mountedRef.current) setDualNetStatus(null);
    }
  }, []);

  useEffect(() => {
    void loadInterfaces();
    void checkDualNetStatus();
  }, [loadInterfaces, checkDualNetStatus]);

  const savedIps = useMemo(() => parseEnabledInterfaceIps(settings), [settings]);
  const savedLimits = useMemo(
    () => parseInterfaceBandwidthLimits(settings.interfaceBandwidthLimitsJson),
    [settings.interfaceBandwidthLimitsJson]
  );

  useEffect(() => {
    if (limitTimerRef.current !== null) return;
    const extSig = `${Boolean(settings.multiWanEnabled)}|${JSON.stringify(savedIps)}|${JSON.stringify(
      buildCleanLimits(savedLimits)
    )}`;
    if (lastAppliedSigRef.current && extSig === lastAppliedSigRef.current) return;
    lastAppliedSigRef.current = extSig;
    setMultiWanEnabled(Boolean(settings.multiWanEnabled));
    setSelectedIps(savedIps);
    setIfaceLimits(savedLimits);
  }, [settings.multiWanEnabled, savedIps, savedLimits, buildCleanLimits]);

  const toggleMultiWan = () => {
    if (limitTimerRef.current !== null) {
      window.clearTimeout(limitTimerRef.current);
      limitTimerRef.current = null;
    }
    const nextEnabled = !multiWanEnabled;
    setMultiWanEnabled(nextEnabled);
    commitSettings(nextEnabled, selectedIps, ifaceLimits);
  };

  const toggleIp = (ip: string) => {
    if (limitTimerRef.current !== null) {
      window.clearTimeout(limitTimerRef.current);
      limitTimerRef.current = null;
    }
    const nextIps = selectedIps.includes(ip)
      ? selectedIps.filter((item) => item !== ip)
      : [...selectedIps, ip];
    setSelectedIps(nextIps);
    commitSettings(multiWanEnabled, nextIps, ifaceLimits);
  };

  const selectAll = () => {
    if (limitTimerRef.current !== null) {
      window.clearTimeout(limitTimerRef.current);
      limitTimerRef.current = null;
    }
    const ipv4s = interfaces.filter((i) => i.family === "IPv4").map((i) => i.address);
    const nextIps = Array.from(
      new Set(ipv4s.length > 0 ? ipv4s : interfaces.map((i) => i.address))
    );
    setSelectedIps(nextIps);
    commitSettings(multiWanEnabled, nextIps, ifaceLimits);
  };

  const clearAll = () => {
    if (limitTimerRef.current !== null) {
      window.clearTimeout(limitTimerRef.current);
      limitTimerRef.current = null;
    }
    setSelectedIps([]);
    commitSettings(multiWanEnabled, [], ifaceLimits);
  };

  const handleLimitChange = (ip: string, rawValue: string) => {
    const parsed = Math.max(0, Number(rawValue) || 0);
    const nextLimits = { ...latestLimitsRef.current, [ip]: parsed };
    setIfaceLimits(nextLimits);
    latestLimitsRef.current = nextLimits;
    if (limitTimerRef.current !== null) {
      window.clearTimeout(limitTimerRef.current);
    }
    limitTimerRef.current = window.setTimeout(() => {
      limitTimerRef.current = null;
      commitSettings(latestEnabledRef.current, latestIpsRef.current, latestLimitsRef.current);
    }, 400);
  };

  const handleFixDualNet = async () => {
    if (!window.fluxRealm?.fixSimultaneousConnections) return;
    setFixingDualNet(true);
    setDualNetError("");
    try {
      const res = await window.fluxRealm.fixSimultaneousConnections();
      if (res?.isFixed) {
        setDualNetStatus({ supported: true, isFixed: true });
        await loadInterfaces();
      } else {
        setDualNetError(
          res?.error ||
            (isAr
              ? "تعذر تطبيق السياسة — تأكد من الموافقة على صلاحية المسؤول (UAC)"
              : "Could not apply policy — please approve the UAC prompt")
        );
      }
    } catch (err) {
      setDualNetError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingDualNet(false);
    }
  };

  const handleDisableDualNet = async () => {
    if (!window.fluxRealm?.disableSimultaneousConnections) return;
    setFixingDualNet(true);
    setDualNetError("");
    try {
      const res = await window.fluxRealm.disableSimultaneousConnections();
      if (!res?.isFixed) {
        setDualNetStatus({ supported: true, isFixed: false });
        await loadInterfaces();
      } else {
        setDualNetError(
          res?.error ||
            (isAr
              ? "تعذر تعطيل السياسة — تأكد من الموافقة على صلاحية المسؤول (UAC)"
              : "Could not disable policy — please approve the UAC prompt")
        );
      }
    } catch (err) {
      setDualNetError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingDualNet(false);
    }
  };

  const chartSeries: BezierSeries[] = useMemo(() => {
    return ifaceSeries.slice(0, 4).map((s, idx) => ({
      id: s.id || `link-${idx}`,
      name: s.name || `Link ${idx + 1}`,
      color: s.color || getStableNetworkColor(s.name || s.id, s.type),
      data: s.data && s.data.length > 0 ? s.data : [0],
      speedBps: s.speedBps ?? s.data?.[s.data.length - 1] ?? 0,
    }));
  }, [ifaceSeries]);

  const totalLiveSpeedBps = useMemo(
    () => chartSeries.reduce((sum, s) => sum + (s.speedBps || 0), 0),
    [chartSeries]
  );

  // Lookup live speed per adapter IP/name
  const getLiveSpeedForIface = (iface: NetworkInterfaceInfo): number => {
    const match = ifaceSeries.find(
      (s) =>
        s.id === iface.address ||
        s.id === iface.id ||
        s.name.toLowerCase() === iface.name.toLowerCase()
    );
    return match?.speedBps ?? match?.data?.[match.data.length - 1] ?? 0;
  };

  const totalTodayNetBytes = useMemo(
    () =>
      dataUsage.todayNetworks.reduce((sum, n) => sum + Math.max(0, n.bytes), 0) ||
      Math.max(1, dataUsage.todayBytes),
    [dataUsage.todayNetworks, dataUsage.todayBytes]
  );

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-5 py-5">
      <div className="max-w-[1160px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Main Configuration Column */}
        <section className="lg:col-span-7 cp-group rounded-2xl p-6 space-y-5">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h2 className="font-display text-[20px] font-semibold text-[var(--cp-on-surface)]">
                {isAr ? "دمج الشبكات المتعددة" : "Multi-Network Bonding"}
              </h2>
              <p className="text-[13px] text-[var(--cp-on-surface-variant)] mt-1">
                {isAr
                  ? "ادمج أكثر من شبكة لزيادة سرعة التحميل المتوازي"
                  : "Combine multiple WAN interfaces for parallel downloads"}
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 text-[11.5px] font-medium pt-1 transition-opacity duration-200 ${
                savedNotice
                  ? "text-[var(--cp-secondary)] opacity-100"
                  : "text-[var(--cp-on-surface-variant)] opacity-75"
              }`}
            >
              {savedNotice && <CheckCircle2 size={13} />}
              <span>
                {savedNotice
                  ? isAr
                    ? "تم الحفظ تلقائياً"
                    : "Auto-saved"
                  : isAr
                  ? "حفظ تلقائي"
                  : "Auto-saves instantly"}
              </span>
            </span>
          </div>

          {/* Enable Toggle Row */}
          <div
            role="checkbox"
            aria-checked={multiWanEnabled}
            tabIndex={0}
            onClick={toggleMultiWan}
            onKeyDown={(e) => {
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                toggleMultiWan();
              }
            }}
            className="fl-focus flex items-center justify-between gap-4 px-4 py-3.5 rounded-xl bg-[var(--cp-surface-lowest)] border border-[var(--cp-outline-variant)] cursor-pointer select-none"
          >
            <div className="min-w-0">
              <span className="text-[13.5px] font-semibold text-[var(--cp-on-surface)] block">
                {isAr ? "تفعيل دمج الشبكات المتعددة" : "Enable Multi-Network Bonding"}
              </span>
              {multiWanEnabled && selectedIps.length === 0 && (
                <span className="text-[11.5px] text-[var(--cp-warning)] mt-0.5 block">
                  {isAr
                    ? "اختر واجهة شبكة واحدة على الأقل لتفعيل الدمج"
                    : "Select at least one adapter to activate bonding"}
                </span>
              )}
            </div>
            <span
              aria-hidden="true"
              className={`w-6 h-6 rounded-md grid place-items-center transition-colors shrink-0 ${
                multiWanEnabled
                  ? "bg-[var(--cp-primary-container)] text-white"
                  : "border border-[var(--cp-outline)] bg-transparent"
              }`}
            >
              {multiWanEnabled && <Check size={14} strokeWidth={3} />}
            </span>
          </div>

          {/* Network Interfaces */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2.5">
                <h3 className="text-[13.5px] font-semibold text-[var(--cp-on-surface)]">
                  {isAr ? "واجهات الشبكة" : "Network Interfaces"}
                </h3>
                <span className="font-mono-tabular text-[11.5px] px-2 py-0.5 rounded-full bg-[var(--cp-surface-high)] text-[var(--cp-on-surface-variant)]">
                  {selectedIps.length}/{interfaces.length} {isAr ? "محدد" : "selected"}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={selectAll}
                  className="fl-focus cp-tonal-btn h-7 px-3 rounded-lg text-[12px] font-medium cursor-pointer"
                >
                  {isAr ? "تحديد الكل" : "Select all"}
                </button>
                <button
                  type="button"
                  onClick={clearAll}
                  className="fl-focus cp-tonal-btn h-7 px-3 rounded-lg text-[12px] font-medium cursor-pointer"
                >
                  {isAr ? "مسح" : "Clear"}
                </button>
                <button
                  type="button"
                  onClick={() => void loadInterfaces()}
                  className="fl-focus cp-tonal-btn h-7 px-3 rounded-lg inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer"
                >
                  {loading && <Loader2 size={12} className="animate-spin" />}
                  <span>{isAr ? "تحديث" : "Refresh"}</span>
                </button>
              </div>
            </div>

            {interfaces.length === 0 ? (
              <div className="rounded-xl bg-[var(--cp-surface-lowest)] border border-[var(--cp-outline-variant)] p-5 text-center text-[13px] text-[var(--cp-on-surface-variant)]">
                {loading
                  ? isAr
                    ? "جاري فحص الشبكات..."
                    : "Scanning network adapters..."
                  : isAr
                  ? "لا توجد واجهات شبكة خارجية نشطة حالياً."
                  : "No active external network interfaces detected."}
              </div>
            ) : (
              <div className="space-y-2.5">
                {interfaces.map((iface) => {
                  const checked = selectedIps.includes(iface.address);
                  const liveSpeed = getLiveSpeedForIface(iface);
                  const netColor = getStableNetworkColor(
                    iface.name || iface.address,
                    iface.type
                  );

                  return (
                    <div
                      key={`${iface.id}-${iface.address}`}
                      onClick={() => toggleIp(iface.address)}
                      className="rounded-xl bg-[var(--cp-surface-lowest)] border px-4 py-3 transition-colors cursor-pointer space-y-2.5"
                      style={{
                        borderColor: checked ? netColor : "var(--cp-outline-variant)",
                      }}
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-[var(--cp-surface-high)] grid place-items-center shrink-0">
                          <AdapterIcon type={iface.type} />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: netColor }}
                            />
                            <span className="text-[13.5px] font-semibold text-[var(--cp-on-surface)] truncate">
                              {iface.name}
                            </span>
                            <span className="font-mono-tabular text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--cp-surface-high)] text-[var(--cp-on-surface-variant)]">
                              {iface.family}
                            </span>
                          </div>
                          <div className="font-mono-tabular text-[11.5px] text-[var(--cp-on-surface-variant)] mt-0.5">
                            {iface.address}
                          </div>
                        </div>

                        <span
                          className="font-mono-tabular text-[12px] font-semibold shrink-0"
                          style={{ color: netColor }}
                        >
                          {liveSpeed > 0 ? formatSpeed(liveSpeed) : "0 KB/s"}
                        </span>

                        <div
                          className={`w-5 h-5 rounded-md grid place-items-center shrink-0 transition-colors ${
                            checked
                              ? "bg-[var(--cp-primary-container)] text-white"
                              : "border border-[var(--cp-outline)] bg-transparent"
                          }`}
                        >
                          {checked && <Check size={13} strokeWidth={3} />}
                        </div>
                      </div>

                      {checked && (
                        <div
                          className="pt-2 border-t border-[var(--cp-outline-variant)]/50 flex items-center justify-between gap-3"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="text-[11.5px] text-[var(--cp-on-surface-variant)]">
                            {isAr
                              ? "حد السرعة لهذه الشبكة (KB/s، 0 = غير محدود)"
                              : "Per-adapter limit (KB/s, 0 = unlimited)"}
                          </span>
                          <input
                            type="number"
                            min={0}
                            dir="ltr"
                            value={ifaceLimits[iface.address] ?? 0}
                            onChange={(e) => handleLimitChange(iface.address, e.target.value)}
                            onBlur={flushLimitSave}
                            className="cp-input w-24 h-7 px-2 rounded-lg font-mono-tabular text-[11.5px] text-center"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Windows Dual-Network Policy Card */}
          {(dualNetStatus?.supported || isDualNetPreview) && (
            <div className="rounded-xl bg-[var(--cp-surface-lowest)] border border-[var(--cp-outline-variant)] p-4 flex items-start justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                {dualNetStatus?.isFixed ? (
                  <CheckCircle2 size={18} className="text-[var(--cp-secondary)] shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert size={18} className="text-[var(--cp-warning)] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13px] font-semibold text-[var(--cp-on-surface)]">
                      {isAr
                        ? "إبقاء الواي فاي متصلاً مع الكابل"
                        : "Keep Wi-Fi Connected Alongside Ethernet"}
                    </span>
                    {isDualNetPreview && (
                      <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-[var(--cp-surface-high)] text-[var(--cp-on-surface-variant)]">
                        {isAr ? "معاينة • ويندوز فقط" : "Preview • Windows only"}
                      </span>
                    )}
                  </div>
                  <p className="text-[12px] text-[var(--cp-on-surface-variant)] mt-0.5">
                    {dualNetStatus?.isFixed
                      ? isAr
                        ? "سياسة ويندوز (fMinimizeConnections = 0) مفعّلة للاتصال المتزامن."
                        : "Windows policy (fMinimizeConnections = 0) is active for simultaneous links."
                      : isAr
                      ? "قد يفصل ويندوز الواي فاي تلقائياً عند توصيل الإيثرنت."
                      : "Windows may disconnect Wi-Fi when Ethernet is plugged in."}
                  </p>
                  {dualNetError && (
                    <p className="text-[11.5px] text-[var(--cp-error)] mt-1">{dualNetError}</p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={fixingDualNet || isDualNetPreview}
                  onClick={() => void handleFixDualNet()}
                  className="fl-focus cp-tonal-btn h-8 px-3 rounded-lg text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
                >
                  {fixingDualNet && <Loader2 size={12} className="animate-spin" />}
                  <span>
                    {dualNetStatus?.isFixed
                      ? isAr
                        ? "إعادة تطبيق"
                        : "Re-apply"
                      : isAr
                      ? "تفعيل"
                      : "Enable"}
                  </span>
                </button>
                {dualNetStatus?.isFixed && !isDualNetPreview && (
                  <button
                    type="button"
                    disabled={fixingDualNet}
                    onClick={() => void handleDisableDualNet()}
                    className="fl-focus h-8 px-3 rounded-lg text-[12px] font-medium bg-[var(--cp-error-container)] text-[var(--cp-error)] hover:opacity-90 cursor-pointer disabled:opacity-60"
                  >
                    {isAr ? "تعطيل" : "Disable"}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* BitTorrent Multi-WAN behavior note */}
          <p className="text-[11.5px] leading-relaxed text-[var(--cp-on-surface-variant)] px-1">
            {isAr
              ? "ملاحظة حول التورنت: يعتمد FluxGet الآن بالكامل على محرك librqbit المدمج لجميع تحميلات التورنت، مع توزيع اتصالات الـ Peers على الكروت النشطة وقياس الاستهلاك والسرعة لكل كرت بدقة."
              : "BitTorrent note: FluxGet now uses the built-in librqbit engine exclusively for all torrent downloads, distributing peer TCP connections across active adapters with exact per-adapter speed limits and usage stats."}
          </p>
        </section>

        {/* Live Telemetry & Data Usage Column */}
        <section className="lg:col-span-5 cp-group rounded-2xl p-5 space-y-5">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="inline-flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#10B981]" />
                <h3 className="text-[13.5px] font-semibold text-[var(--cp-on-surface)]">
                  {isAr ? "سرعة التحميل" : "Download speed"}
                </h3>
              </div>
              <span className="font-mono-tabular text-[12px] text-[var(--cp-on-surface-variant)]">
                {chartSeries.filter((s) => (s.speedBps || 0) > 0).length} {isAr ? "نشط" : "active"}
              </span>
            </div>

            <div className="flex items-baseline justify-between gap-3 flex-wrap">
              <div className="font-mono-tabular text-[26px] font-semibold text-[var(--cp-on-surface)]">
                {totalLiveSpeedBps > 0 ? formatSpeed(totalLiveSpeedBps) : "0 KB/s"}
              </div>
              <div className="flex items-center gap-3 text-[11.5px] font-mono-tabular">
                {chartSeries.map((s) => (
                  <span key={s.id} className="inline-flex items-center gap-1.5 text-[var(--cp-on-surface-variant)]">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: s.color }} />
                    <span>{s.speedBps && s.speedBps > 0 ? formatSpeed(s.speedBps) : "0 KB/s"}</span>
                  </span>
                ))}
              </div>
            </div>

            <SmoothTelemetryChart series={chartSeries} height={160} />
          </div>

          <div className="pt-4 border-t border-[var(--cp-outline-variant)]/60 space-y-3.5">
            <h3 className="text-[13.5px] font-semibold text-[var(--cp-on-surface)]">
              {isAr ? "استهلاك البيانات" : "Data usage"}
            </h3>

            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-[var(--cp-surface-lowest)] border border-[var(--cp-outline-variant)] p-3">
                <div className="text-[11.5px] text-[var(--cp-on-surface-variant)]">
                  {isAr ? "اليوم" : "Today"}
                </div>
                <div className="font-mono-tabular text-[15px] font-semibold text-[var(--cp-on-surface)] mt-1">
                  {formatBytes(dataUsage.todayBytes)}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--cp-surface-lowest)] border border-[var(--cp-outline-variant)] p-3">
                <div className="text-[11.5px] text-[var(--cp-on-surface-variant)]">
                  {isAr ? "هذا الشهر" : "This month"}
                </div>
                <div className="font-mono-tabular text-[15px] font-semibold text-[var(--cp-on-surface)] mt-1">
                  {formatBytes(dataUsage.monthBytes)}
                </div>
              </div>
            </div>

            {dataUsage.todayNetworks.length > 0 && (
              <div className="space-y-2.5">
                {dataUsage.todayNetworks.map((net) => {
                  const pct = Math.min(100, Math.max(2, (net.bytes / totalTodayNetBytes) * 100));
                  const barColor = getStableNetworkColor(
                    net.name || net.ip || net.id,
                    net.type === "default" ? "other" : net.type
                  );
                  const live =
                    ifaceSeries.find(
                      (s) => s.id === net.ip || s.name.toLowerCase() === net.name.toLowerCase()
                    )?.speedBps ?? 0;
                  return (
                    <div key={net.id} className="space-y-1">
                      <div className="flex items-center justify-between text-[12px] gap-2">
                        <span className="inline-flex items-center gap-2 min-w-0 text-[var(--cp-on-surface)] font-medium">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: barColor }}
                          />
                          <span className="truncate">{net.name}</span>
                        </span>
                        <span className="font-mono-tabular text-[11.5px] text-[var(--cp-on-surface-variant)] shrink-0">
                          {formatBytes(net.bytes)}
                          {live > 0 ? ` • ${formatSpeed(live)}` : ""}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--cp-surface-high)] overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${pct}%`, backgroundColor: barColor }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={onResetDataUsage}
                className="fl-focus inline-flex items-center gap-1.5 text-[12px] text-[var(--cp-on-surface-variant)] hover:text-[var(--cp-on-surface)] cursor-pointer"
              >
                <RotateCcw size={12.5} />
                <span>{isAr ? "تصفير العدادات" : "Reset counters"}</span>
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
