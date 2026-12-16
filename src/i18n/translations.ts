import { DownloadCategory, Locale } from "../types/app";

export const CATEGORY_LABELS: Record<DownloadCategory, { ar: string; en: string }> = {
  Videos: { ar: "الفيديوهات", en: "Videos" },
  Audio: { ar: "الصوتيات", en: "Audio" },
  Compressed: { ar: "الأرشيفات المضغوطة", en: "Compressed" },
  Documents: { ar: "المستندات", en: "Documents" },
  Programs: { ar: "التطبيقات", en: "Programs" },
  Torrent: { ar: "التورنت", en: "Torrent" },
  Other: { ar: "المتفرقات", en: "Other" },
};

export const UI_COPY: Record<
  Locale,
  {
    addUrl: string;
    options: string;
    resume: string;
    complete: string;
    incomplete: string;
    properties: string;
    expiredLinkHint: string;
    replaceUrl: string;
    apply: string;
    ok: string;
    cancel: string;
    close: string;
    generalTab: string;
    proxyTab: string;
    maxConnections: string;
    downloadDir: string;
    tempDir: string;
    limitBandwidth: string;
    unlimitedHint: string;
    ntlmWarning: string;
    wsConnected: string;
  }
> = {
  ar: {
    addUrl: "إضافة رابط",
    options: "الإعدادات",
    resume: "استئناف",
    complete: "المكتملة",
    incomplete: "غير المكتملة",
    properties: "الخصائص واستبدال الرابط",
    expiredLinkHint: "عند انتهاء صلاحية الرابط (HTTP 410 Gone)، استبدله بالرابط الجديد دون فقدان الأجزاء المحفوظة.",
    replaceUrl: "الرابط المحدّث",
    apply: "تطبيق",
    ok: "موافق",
    cancel: "إلغاء",
    close: "إغلاق",
    generalTab: "عام",
    proxyTab: "الوكيل والمصادقة",
    maxConnections: "أقصى عدد اتصالات (1–32)",
    downloadDir: "مجلد التنزيلات",
    tempDir: "مجلد التخزين المؤقت",
    limitBandwidth: "تقييد السرعة (KB/s)",
    unlimitedHint: "0 = غير محدود",
    ntlmWarning: "تم تفعيل مصادقة NTLM: تم خفض عدد الاتصالات تلقائياً إلى 12 لتفادي اختناق المصافحة.",
    wsConnected: "جسر WebSocket نشط",
  },
  en: {
    addUrl: "Add URL",
    options: "Options",
    resume: "Resume",
    complete: "Complete",
    incomplete: "Incomplete",
    properties: "Properties & Replace URL",
    expiredLinkHint: "When a link expires (HTTP 410 Gone), replace it with a fresh URL to resume without losing saved segments.",
    replaceUrl: "Updated URL",
    apply: "Apply",
    ok: "OK",
    cancel: "Cancel",
    close: "Close",
    generalTab: "General",
    proxyTab: "Proxy & Auth",
    maxConnections: "Max Connections per Download (1–32)",
    downloadDir: "Download Directory",
    tempDir: "Temporary Directory",
    limitBandwidth: "Limit Bandwidth (KB/s)",
    unlimitedHint: "0 = unlimited",
    ntlmWarning: "NTLM Auth active: threads automatically capped to 12 to prevent handshake bottleneck.",
    wsConnected: "WebSocket Bridge Ready",
  },
};
