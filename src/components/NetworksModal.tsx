import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Cable,
  CheckCircle2,
  CheckSquare,
  Gauge,
  Globe,
  Loader2,
  Network,
  PowerOff,
  RefreshCw,
  ShieldAlert,
  Square,
  Usb,
  Wifi,
  Wrench,
  X,
} from "lucide-react";
import {
  fetchNetworkInterfaces,
  parseEnabledInterfaceIps,
  parseInterfaceBandwidthLimits,
} from "../engine/downloadEngine";
import { AppSettings, Locale, NetworkInterfaceInfo, NetworkInterfaceType } from "../types/app";
import { InfoHint } from "./InfoHint";
import { getStableNetworkColor } from "./fluent/FluentTransfers";

interface NetworksModalProps {
  locale: Locale;
  isOpen: boolean;
  settings: AppSettings;
  onClose: () => void;
  onApplySettings: (updated: AppSettings) => void;
}

const COPY = {
  ar: {
    title: "دمج الشبكات (Multi-WAN)",
    titleTip:
      "تقسيم أجزاء التنزيل على عدة شبكات متصلة في نفس الوقت. تتحقق المضاعفة الفعلية للسرعة عند ربط مصادر إنترنت مستقلة (مثل Wi-Fi + USB Tethering) مع الخوادم الداعمة للاستئناف.",
    enableLabel: "تفعيل الدمج متعدد الشبكات",
    enableTip: "يوزع اتصالات التنزيل على الشبكات المحددة أدناه بنظام تقسيم الأجزاء الذكي.",
    refresh: "تحديث",
    selectAll: "تحديد الكل",
    clearAll: "إلغاء الكل",
    available: "الشبكات المتصلة",
    selectedCount: "مختارة",
    empty: "لا توجد واجهات شبكة خارجية نشطة حالياً.",
    noSelectionWarn: "اختر شبكة واحدة على الأقل أو أوقف الدمج.",
    cancel: "إلغاء",
    save: "حفظ",
    limitHint: "الحد الافتراضي (KB/s، 0 = غير محدود)",
    types: {
      wifi: "Wi-Fi",
      usb: "USB Tethering",
      ethernet: "Ethernet",
      other: "شبكة",
    },
  },
  en: {
    title: "Multi-Network Bonding",
    titleTip:
      "Splits download segments across multiple active networks simultaneously. True speed aggregation requires independent internet gateways (e.g. Wi-Fi + USB Tethering) and HTTP Range support.",
    enableLabel: "Enable Multi-Network Bonding",
    enableTip: "Distributes download workers across selected adapters via socket binding & work-stealing.",
    refresh: "Refresh",
    selectAll: "Select all",
    clearAll: "Clear",
    available: "Network Interfaces",
    selectedCount: "selected",
    empty: "No active external network interfaces detected.",
    noSelectionWarn: "Select at least one interface or disable bonding.",
    cancel: "Cancel",
    save: "Save",
    limitHint: "Default limit (KB/s, 0 = unlimited)",
    types: {
      wifi: "Wi-Fi",
      usb: "USB Tethering",
      ethernet: "Ethernet",
      other: "Adapter",
    },
  },
} as const;

function AdapterIcon({ type }: { type: NetworkInterfaceType }) {
  if (type === "wifi") return <Wifi className="w-4 h-4 text-sky-500" />;
  if (type === "usb") return <Usb className="w-4 h-4 text-emerald-500" />;
  if (type === "ethernet") return <Cable className="w-4 h-4 text-[var(--fl-accent)]" />;
  return <Globe className="w-4 h-4 text-[var(--fl-sub)]" />;
}

export const NetworksModal: React.FC<NetworksModalProps> = ({
  locale,
  isOpen,
  settings,
  onClose,
  onApplySettings,
}) => {
  const t = COPY[locale];
  const [interfaces, setInterfaces] = useState<NetworkInterfaceInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [multiWanEnabled, setMultiWanEnabled] = useState(Boolean(settings.multiWanEnabled));
  const [selectedIps, setSelectedIps] = useState<string[]>(() => parseEnabledInterfaceIps(settings));
  const [ifaceLimits, setIfaceLimits] = useState<Record<string, number>>(() =>
    parseInterfaceBandwidthLimits(settings.interfaceBandwidthLimitsJson)
  );
  const [dualNetStatus, setDualNetStatus] = useState<{
    supported: boolean;
    isFixed: boolean;
  } | null>(null);
  const [fixingDualNet, setFixingDualNet] = useState(false);
  const [dualNetError, setDualNetError] = useState("");
  const wasOpenRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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
            (locale === "ar"
              ? "تعذر تطبيق الإعداد — تأكد من الموافقة على صلاحية المسؤول (UAC)"
              : "Could not apply policy — please approve the UAC administrator prompt")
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
            (locale === "ar"
              ? "تعذر إلغاء الإعداد — تأكد من الموافقة على صلاحية المسؤول (UAC)"
              : "Could not disable policy — please approve the UAC administrator prompt")
        );
      }
    } catch (err) {
      setDualNetError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingDualNet(false);
    }
  };

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setMultiWanEnabled(Boolean(settings.multiWanEnabled));
      setSelectedIps(parseEnabledInterfaceIps(settings));
      setIfaceLimits(parseInterfaceBandwidthLimits(settings.interfaceBandwidthLimitsJson));
      setDualNetError("");
      void loadInterfaces();
      void checkDualNetStatus();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, settings, loadInterfaces, checkDualNetStatus]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  const toggleIp = (ip: string) => {
    setSelectedIps((prev) =>
      prev.includes(ip) ? prev.filter((item) => item !== ip) : [...prev, ip]
    );
  };

  const selectAll = () => {
    const ipv4s = interfaces.filter((i) => i.family === "IPv4").map((i) => i.address);
    const all = ipv4s.length > 0 ? ipv4s : interfaces.map((i) => i.address);
    setSelectedIps(Array.from(new Set(all)));
  };

  const clearAll = () => {
    setSelectedIps([]);
  };

  const handleSave = () => {
    onApplySettings({
      ...settings,
      multiWanEnabled,
      enabledInterfaceIpsJson: JSON.stringify(selectedIps),
      interfaceBandwidthLimitsJson: JSON.stringify(ifaceLimits),
    });
    onClose();
  };

  const activeSelectedCount = interfaces.filter((i) => selectedIps.includes(i.address)).length;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={t.title}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-2xl fl-glass-modal text-[var(--fl-text)] overflow-hidden max-h-[92vh] flex flex-col"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--fl-stroke)] fl-recessed">
              <div className="flex items-center gap-2 min-w-0">
                <Network className="w-4 h-4 text-[var(--fl-accent)] shrink-0" />
                <h2 className="text-sm font-semibold truncate">{t.title}</h2>
                <InfoHint text={t.titleTip} side="bottom" align="start" />
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={locale === "ar" ? "إغلاق" : "Close"}
                className="fl-focus w-8 h-8 inline-flex items-center justify-center rounded-lg text-[var(--fl-sub)] hover:text-[var(--fl-text)] hover:bg-[var(--fl-card-hover)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              {/* Master Enable Toggle */}
              <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)] cursor-pointer">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--fl-text)]">
                  <span>{t.enableLabel}</span>
                  <InfoHint text={t.enableTip} side="bottom" align="start" />
                </span>
                <input
                  type="checkbox"
                  checked={multiWanEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setMultiWanEnabled(checked);
                    if (checked && selectedIps.length === 0 && interfaces.length > 0) {
                      selectAll();
                    }
                  }}
                  className="w-4 h-4 rounded accent-[var(--fl-accent)] shrink-0 cursor-pointer"
                />
              </label>

              {/* Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--fl-text)]">
                  <span>{t.available}</span>
                  <span className="px-2 py-0.5 rounded-md bg-[var(--fl-card)] border border-[var(--fl-stroke)] text-[11px] tabular-nums text-[var(--fl-sub)]">
                    {activeSelectedCount}/{interfaces.length} {t.selectedCount}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={selectAll}
                    disabled={interfaces.length === 0}
                    className="fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] disabled:opacity-40 cursor-pointer transition"
                  >
                    <CheckSquare className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                    <span>{t.selectAll}</span>
                  </button>
                  <button
                    type="button"
                    onClick={clearAll}
                    disabled={selectedIps.length === 0}
                    className="fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] disabled:opacity-40 cursor-pointer transition"
                  >
                    <Square className="w-3.5 h-3.5 text-[var(--fl-sub)]" />
                    <span>{t.clearAll}</span>
                  </button>
                  <button
                    type="button"
                    onClick={loadInterfaces}
                    disabled={loading}
                    className="fl-focus inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] disabled:opacity-50 cursor-pointer transition"
                  >
                    {loading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--fl-accent)]" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5 text-[var(--fl-accent)]" />
                    )}
                    <span>{t.refresh}</span>
                  </button>
                </div>
              </div>

              {/* Interfaces List */}
              {loading && interfaces.length === 0 ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--fl-sub)]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{locale === "ar" ? "جارٍ فحص الشبكات..." : "Scanning adapters..."}</span>
                </div>
              ) : interfaces.length === 0 ? (
                <div className="py-8 px-4 rounded-xl border border-dashed border-[var(--fl-stroke)] text-center text-xs text-[var(--fl-sub)]">
                  {t.empty}
                </div>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto pe-0.5">
                  {interfaces.map((iface) => {
                    const checked = selectedIps.includes(iface.address);
                    const limitVal = ifaceLimits[iface.address] ?? 0;
                    return (
                      <div
                        key={iface.id}
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest("input, button")) return;
                          toggleIp(iface.address);
                        }}
                        onKeyDown={(e) => {
                          if ((e.target as HTMLElement).closest("input, button")) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            toggleIp(iface.address);
                          }
                        }}
                        className={`fl-focus flex items-center gap-3 p-3 rounded-xl border transition-colors cursor-pointer ${
                          checked
                            ? "bg-[var(--fl-accent-soft)]"
                            : "border-[var(--fl-stroke)] bg-[var(--fl-card)]/70 hover:bg-[var(--fl-card)]"
                        }`}
                        style={
                          checked
                            ? { borderColor: getStableNetworkColor(iface.name || iface.address, iface.type) }
                            : undefined
                        }
                      >
                        <div className="w-9 h-9 rounded-lg bg-[var(--fl-bg)] border border-[var(--fl-stroke)] grid place-items-center shrink-0">
                          <AdapterIcon type={iface.type} />
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{
                                backgroundColor: getStableNetworkColor(
                                  iface.name || iface.address,
                                  iface.type
                                ),
                              }}
                            />
                            <span className="text-xs font-semibold text-[var(--fl-text)] truncate" dir="auto">
                              {iface.name}
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-sub)]">
                              {t.types[iface.type]}
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono-tabular bg-[var(--fl-bg)] border border-[var(--fl-stroke)] text-[var(--fl-sub)]">
                              {iface.family}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-3 text-[11px] font-mono-tabular text-[var(--fl-sub)]" dir="ltr">
                            <span className="text-[var(--fl-text)] font-medium">{iface.address}</span>
                            {iface.mac && iface.mac !== "00:00:00:00:00:00" && (
                              <span className="opacity-75">{iface.mac}</span>
                            )}
                          </div>
                        </div>

                        <div
                          className="flex items-center gap-1.5 shrink-0"
                          title={t.limitHint}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Gauge className="w-3.5 h-3.5 text-[var(--fl-sub)] shrink-0" />
                          <input
                            type="number"
                            min={0}
                            step={50}
                            value={limitVal}
                            onChange={(e) => {
                              const nextVal = Math.max(0, Math.round(Number(e.target.value) || 0));
                              setIfaceLimits((prev) => ({
                                ...prev,
                                [iface.address]: nextVal,
                              }));
                            }}
                            aria-label={`${iface.name} ${t.limitHint}`}
                            className="fl-focus w-20 px-2 py-1 text-[11px] font-mono-tabular rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-input)] text-[var(--fl-text)] outline-none"
                          />
                          <span dir="ltr" className="text-[10px] text-[var(--fl-sub)]">
                            KB/s
                          </span>
                        </div>

                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleIp(iface.address)}
                          className="w-4 h-4 rounded accent-[var(--fl-accent)] shrink-0 cursor-pointer"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {multiWanEnabled && activeSelectedCount === 0 && (
                <div className="p-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-600 dark:text-amber-300">
                  {t.noSelectionWarn}
                </div>
              )}

              {/* Windows Simultaneous Wi-Fi + Ethernet Helper */}
              {dualNetStatus?.supported && (
                <div className="p-3 rounded-xl border border-[var(--fl-stroke)] bg-[var(--fl-card)]/70 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2 min-w-0">
                      {dualNetStatus.isFixed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                      ) : (
                        <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-semibold text-[var(--fl-text)]">
                          {locale === "ar"
                            ? "منع ويندوز من فصل الواي فاي عند توصيل الإيثرنت"
                            : "Keep Wi-Fi Connected Alongside Ethernet"}
                        </div>
                        <p className="text-[11px] text-[var(--fl-sub)] leading-relaxed">
                          {dualNetStatus.isFixed
                            ? locale === "ar"
                              ? "تم تفعيل سياسة ويندوز (fMinimizeConnections = 0) للاتصال المتزامن. في أجهزة Lenovo/Dell تأكد أيضاً من إيقاف LAN/WLAN Switching من إعدادات BIOS أو كرت الواي فاي إذا استمر الفصل."
                              : "Windows policy (fMinimizeConnections = 0) is active for simultaneous links. On Lenovo/Dell laptops, also keep BIOS LAN/WLAN Auto Switching disabled if Windows still drops Wi-Fi."
                            : locale === "ar"
                            ? "ويندوز يفصل الواي فاي تلقائياً بعد دقائق من توصيل الكابل. اضغط لتعطيل هذا السلوك وتشغيل الشبكتين معاً."
                            : "Windows automatically disconnects Wi-Fi when Ethernet is plugged in. Click Fix to allow both connections simultaneously."}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={fixingDualNet}
                        onClick={handleFixDualNet}
                        className={`fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-lg shrink-0 cursor-pointer transition disabled:opacity-60 ${
                          dualNetStatus.isFixed
                            ? "border border-[var(--fl-stroke)] bg-[var(--fl-bg)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)]"
                            : "bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white"
                        }`}
                      >
                        {fixingDualNet ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Wrench className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {dualNetStatus.isFixed
                            ? locale === "ar"
                              ? "إعادة التطبيق"
                              : "Re-apply"
                            : locale === "ar"
                            ? "إصلاح الاتصال المتزامن"
                            : "Enable Dual Network"}
                        </span>
                      </button>

                      {dualNetStatus.isFixed && (
                        <button
                          type="button"
                          disabled={fixingDualNet}
                          onClick={handleDisableDualNet}
                          className="fl-focus inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 shrink-0 cursor-pointer transition disabled:opacity-60"
                        >
                          <PowerOff className="w-3.5 h-3.5" />
                          <span>{locale === "ar" ? "إلغاء التفعيل" : "Disable"}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {dualNetError && (
                    <p className="text-[11px] text-rose-500">{dualNetError}</p>
                  )}
                </div>
              )}

              {/* Actions */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--fl-stroke)]">
                <button
                  type="button"
                  onClick={onClose}
                  className="fl-focus px-4 py-2 text-xs font-medium rounded-lg border border-[var(--fl-stroke)] bg-[var(--fl-card)] hover:bg-[var(--fl-card-hover)] text-[var(--fl-text)] cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  className="fl-focus px-4 py-2 text-xs font-semibold rounded-lg bg-[var(--fl-accent)] hover:bg-[var(--fl-accent-hover)] text-white cursor-pointer transition-all duration-150 ease-out active:scale-[0.97]"
                >
                  {t.save}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
