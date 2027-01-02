# FluxGet — Windows Desktop Rebranding & Implementation Plan

> **تنويه مهم (Disclaimer):** جميع التصاميم والشاشات المرجعية المدرجة في هذه الخطة هي **نسخ مبدئية توضيحية (Preliminary Illustrative Prototypes)** الغرض منها توضيح الهوية البصرية، توزيع العناصر، وتجربة المستخدم المستهدفة لنسخة الويندوز. عند التنفيذ البرمجي، يتم ربطها بالبيانات الفعلية، وحالات النظام الحقيقية، ودعم اللغة العربية (`RTL`) الكامل حسب بنية الكود.

---

## 1. الرؤية والهدف (Vision & Goals)
- **اسم التطبيق:** **FluxGet** (تطبيق إدارة تحميلات مخصص للويندوز — بدون متصفح مدمج).
- **الهدف الأول — واجهة هادئة واحترافية:** إزالة البهرجة البصرية، والظلال الثقيلة، وصناديق الأيقونات الزخرفية، والحدود المكررة، لتحقيق راحة العين والعقل أثناء متابعة التحميلات.
- **الهدف الثاني — توحيد التجربة مع نسخة الأندرويد:** توحيد المصطلحات والتقسيم الأساسي (`Queue | Library`) والهوية البصرية (**Cobalt Pulse**) بين الويندوز والأندرويد مع احترام طبيعة سطح المكتب.

---

## 2. الهوية البصرية ونظام التصميم (Brand & Design System)

### الشعار وأيقونة التطبيق (Brand Mark)
- **الشكل الهندسي:** مربع منحني الحواف (**Squircle** — `rounded-xl` / `rounded-lg`) باللون الكوبالت `#2563EB` — **ممنوع استخدام الشكل الدائري أو الأيقونة القديمة (`F` + سهم)**.
- **الرمز الداخلي:** مستطيل أبيض مفتوح (`stroke="#FFFFFF"`) يتوسطه سهم تحميل باللون الزمردي (`stroke="#4EDEA3"`).
- **أماكن الاستخدام:** أيقونة التطبيق، الشريط الجانبي، و**ويدجت سطح المكتب المصغر (Desktop Widget)** مع شارة **عدد النوافذ المصغرة المفتوحة** (مع إرفاق نفس أيقونة الأندرويد لإعادة استخدامها مباشرة دون إعادة بناء).

### لوحة الألوان — الوضع الداكن (Dark Mode — Neutral Charcoal-Gray)
| الدور | القيمة | الاستخدام |
|---|---|---|
| `brand-cobalt` / `primary-container` | `#2563EB` | الأزرار الأساسية، شعار التطبيق، والاختيار النشط |
| `brand-emerald` / `secondary` | `#10B981` / `#4EDEA3` | حالة الاكتمال، التوفير، والمنحنى الثانوي (`Ethernet`) |
| `brand-cyan` / `tertiary` | `#0EA5E9` / `#89CEFF` | المؤشرات الثانوية والتفاصيل التقنية |
| `background` / `surface` | `#12131A` | الخلفية الرئيسية للنافذة |
| `surface-container-lowest` | `#0D0E15` | الشريط الجانبي، حقول الإدخال، خلفية النوافذ |
| `surface-container-low` | `#1A1B23` | حاويات القوائم المجمعة والبطاقات الهادئة |
| `surface-container` | `#1E1F27` | النوافذ المنبثقة والبطاقات المرتفعة |
| `surface-container-high` | `#292931` | الأزرار الثانوية، شارات الامتدادات، التبويبات غير النشطة |
| `surface-container-highest` | `#34343C` | حالات التمرير والعناصر الأعلى ارتفاعاً |
| `primary` / `on-primary` | `#B4C5FF` / `#002A78` | النصوص المميزة والمنحنى الأساسي (`Wi-Fi`) |
| `on-primary-container` / `on-secondary` | `#EEEFFF` / `#003824` | النصوص فوق الحاويات المميزة |
| `on-surface` / `on-surface-variant` | `#E3E1EC` / `#C6C5CF` | النصوص الأساسية والفرعية |
| `outline` / `outline-variant` | `#909099` / `#46464E` | الفواصل الدقيقة (`divide-y`) وحدود الحاويات |
| `success` / `warning` / `error` / `info` | `#68DBA9` / `#FFB77D` / `#FFB4AB` / `#93CCFF` | حالات النظام، التنبيهات، والأخطاء (`#005137` / `#6E3900` / `#93000B` / `#004B73` للخلفيات) |

### لوحة الألوان — الوضع الفاتح (Light Mode — Crisp Daylight Slate)
| الدور | القيمة | الاستخدام |
|---|---|---|
| `primary` / `on-primary` | `#004AC6` / `#FFFFFF` | الروابط، الأيقونات النشطة، والنصوص فوق الأزرار الأساسية |
| `primary-container` / `on-primary-container` | `#2563EB` / `#EEEFFF` | الأزرار الأساسية والاختيار النشط (Cobalt) |
| `secondary` / `on-secondary` | `#006C49` / `#FFFFFF` | حالة الاكتمال، التوفير، والمنحنى الثانوي (`Ethernet`) |
| `secondary-container` / `on-secondary-container` | `#6CF8BB` / `#00714D` | شارات النجاح والتوفير في الوضع الفاتح |
| `tertiary` | `#005A82` | المؤشرات الثانوية والتفاصيل التقنية |
| `background` / `surface` / `surface-dim` | `#F8F9FF` / `#F8F9FF` / `#CBDBF5` | الخلفية الرئيسية للنافذة |
| `surface-container-lowest` | `#FFFFFF` | البطاقات المرتفعة، حقول الإدخال، النوافذ المنبثقة |
| `surface-container-low` | `#EFF4FF` | الشريط الجانبي وحاويات القوائم المجمعة الهادئة |
| `surface-container` | `#E5EEFF` | البطاقات الثانوية ومناطق التجميع |
| `surface-container-high` | `#DCE9FF` | الأزرار الثانوية، شارات الامتدادات، التبويبات غير النشطة |
| `surface-container-highest` | `#D3E4FE` | حالات التمرير والعناصر الأعلى ارتفاعاً |
| `on-surface` / `on-surface-variant` | `#0B1C30` / `#434655` | النصوص الأساسية والفرعية |
| `outline` / `outline-variant` | `#737686` / `#C3C6D7` | الفواصل الدقيقة (`divide-y`) وحدود الحاويات |
| `success` / `warning` / `error` / `info` | `#006C4A` / `#904D00` / `#BF0715` / `#006398` | حالات النظام، التنبيهات، والأخطاء (مع حاويات `#85F8C4` / `#FFDCC3` / `#FFDAD6` / `#CCE5FF`) |

### الخطوط (Typography — EN & AR Pairing)
- **العناوين (`display` / `headline`):** `Outfit` (600–700) للإنجليزية، مع **`Readex Pro`** (600–700) للعناوين العربية لتناغم العرض الهندسي والوزن البصري.
- **النصوص والأزرار (`title` / `body` / `label`):** `Geist` (400–600) للإنجليزية، مع **`IBM Plex Sans Arabic`** (400–600) للنصوص العربية، القوائم، والأزرار لوضوح القراءة في المقاسات الصغيرة.
- **الأرقام والبيانات (`mono`):** `Geist Mono` مع `tabular-nums` و`dir="ltr"` دائماً (للسرعات، الأحجام، الوقت المتبقي، عناوين IP، وشارات امتداد الملفات بأحرف كبيرة مثل `ZIP`, `MP4`, `ISO`).

---

## 3. الهيكل العام الموحد (App Shell & Navigation)
- **الشريط الجانبي الأيسر (`64px`):** خلفية `#0D0E15` (داكن) أو `#EFF4FF` (فاتح) مع فاصل `1px` (ينعكس لليمين في `RTL`):
  - أعلى الشريط: شعار FluxGet + أزرار التنقل الرئيسية (`Downloads`, `Scheduler`, `Multi-Network Bonding` مع نقطة خضراء عند التفعيل).
  - أسفل الشريط: أزرار الأدوات (`AR/EN`, تبديل السمة `Light/Dark`, و`Options`).
- **شريط العنوان العلوي (`56px`):** عنوان القسم (`FluxGet • Downloads`)، شارة التحديث (`Update`) عند توفرها، شارة الشبكات المدمجة (`2 WAN`)، وأزرار التحكم بالنافذة.

---

## 4. الشاشات والمكونات (نسخ مبدئية توضيحية — Dark / Light / AR)

### 4.1 قائمة التحميلات والمكتبة (`Queue | Library`)
- **نسخ Queue:**
  - Dark (EN): `screens/desktop-downloads/DesktopDownloads.html`
  - Light (EN): `screens/desktop-downloads-light/DesktopDownloadsLight.html`
  - Dark (AR RTL): `screens/desktop-downloads-ar/DesktopDownloadsAr.html`
- **نسخ Library:**
  - Dark (EN): `screens/desktop-library/DesktopLibrary.html`
  - Light (EN): `screens/desktop-library-light/DesktopLibraryLight.html`
  - Dark (AR RTL): `screens/desktop-library-ar/DesktopLibraryAr.html`
- **التصميم:**
  - شريط علوي موحد يحتوي على محوّل `Queue | Library`، زر `+ Add URL`، وأدوات التحكم الجماعية الهادئة (`Pause All`, `Resume All`, `Select`).
  - **في Queue:** تجميع الملفات داخل حاويتين هادئتين (`Downloading` و`Paused & Failed`) بفواصل `divide-y` بدلاً من بطاقات منفصلة مزدحمة. كل صف يعرض أيقونة الحالة/الامتداد، اسم الملف، التفاصيل، زر إيقاف/استئناف/إعادة، وسهم `chevron_right` (أو `chevron_left` في `RTL`) للدخول لصفحة التفاصيل.
  - **في Library:** فلاتر هادئة (`All`, `Video`, `Audio`, `Archives`, `Documents`) وتجميع زمني (`Today`, `Yesterday`) مطابق لنسخة الأندرويد.

### 4.2 صفحة تفاصيل التحميل (`Download Details`)
- **النسخ التوضيحية:**
  - Dark (EN): `screens/desktop-download-detail/DesktopDownloadDetail.html`
  - Light (EN): `screens/desktop-download-detail-light/DesktopDownloadDetailLight.html`
  - Dark (AR RTL): `screens/desktop-download-detail-ar/DesktopDownloadDetailAr.html`
- **التصميم:**
  - استبدال توسيع البطاقة (Expand) بصفحة تفاصيل مستقلة تُفتح عند الضغط على أي ملف، مع زر رجوع واضح (`Back to Queue` / `Back to Library`).
  - بطاقة ملخص الملف في الأعلى (مع إخفاء شريط التقدم 100% في حالة الملفات المكتملة منعاً للتكرار).
  - عمود أول: رابط المصدر مع زر نسخ، مسار الحفظ وSHA-256، والاتصالات والحد الأقصى للسرعة.
  - **عمود ثانٍ — Speed Telemetry:** منحنى **Cubic Bezier انسيابي** (وليس متكسراً) يوضح **سرعة كل شبكة وحدها** (مثلاً `Wi-Fi` و`Ethernet`) مع مفتاح قراءة واضح ومتوسط وأقصى سرعة إجمالية.

### 4.3 إضافة رابط / دفعة / تورنت (`Add URL`)
- **النسخ التوضيحية:**
  - Dark (EN): `screens/desktop-add-url/DesktopAddUrl.html`
  - Light (EN): `screens/desktop-add-url-light/DesktopAddUrlLight.html`
  - Dark (AR RTL): `screens/desktop-add-url-ar/DesktopAddUrlAr.html`
- **التصميم:**
  - نافذة منبثقة بثلاثة تبويبات: `Single URL | Batch (.txt) | Torrent`.
  - **دعم تحميل الفيديوهات داخل Single URL:** عند لصق رابط فيديو والضغط على `Probe` (أو الكشف التلقائي)، تظهر شارة `VIDEO` ويظهر قسم **Video Quality** باختيارات الجودات والصيغ المتاحة (`2160p 4K MP4`, `1080p HD MP4`, `720p MP4`, `Audio Only M4A`) مع حجم كل جودة.
  - حاوية سفلية هادئة تعرض حالة دمج الشبكات (`2 networks bonded • Wi-Fi + Ethernet`) وخيارات النقل المتقدمة القابلة للطي.

### 4.4 المجدول (`Download Scheduler`)
- **النسخ التوضيحية:**
  - Dark (EN): `screens/desktop-scheduler/DesktopScheduler.html`
  - Light (EN): `screens/desktop-scheduler-light/DesktopSchedulerLight.html`
  - Dark (AR RTL): `screens/desktop-scheduler-ar/DesktopSchedulerAr.html`
- **التصميم:**
  - رأس بسيط مع مفتاح تشغيل المجدول ومحول `12h / 24h`.
  - نموذج واضح لاسم الجدولة، حد السرعة، نافذة وقت البدء والانتهاء، أيام التكرار، والإجراء عند الانتهاء (`None`, `Open Folder`, `Sleep PC`, `Shutdown PC`).

### 4.5 دمج الشبكات (`Multi-Network Bonding`)
- **النسخ التوضيحية:**
  - Dark (EN): `screens/desktop-network-bonding/DesktopNetworkBonding.html`
  - Light (EN): `screens/desktop-network-bonding-light/DesktopNetworkBondingLight.html`
  - Dark (AR RTL): `screens/desktop-network-bonding-ar/DesktopNetworkBondingAr.html`
- **التصميم:**
  - **عمود أول:** تفعيل الدمج، قائمة واجهات الشبكة (`Wi-Fi`, `Ethernet`, إلخ) مع إظهار **السرعة الحية لكل شبكة وحدها** داخل بطاقة الواجهة، وبطاقة سياسة الويندوز (`fMinimizeConnections = 0`).
  - **عمود ثانٍ:** لوحة السرعة الإجمالية مع **منحنيين انسيابيين منفصلين** يوضحان مساهمة كل شبكة على حدة، وقسم `Data usage` الذي يعرض استهلاك وسرعة كل شبكة وحدها.

### 4.6 الإعدادات (`Options`)
- **النسخ التوضيحية:**
  - Dark (EN): `screens/desktop-options/DesktopOptions.html`
  - Light (EN): `screens/desktop-options-light/DesktopOptionsLight.html`
  - Dark (AR RTL): `screens/desktop-options-ar/DesktopOptionsAr.html`
- **التصميم:**
  - تخطيط من عمودين: **قائمة جانبية رأسية** (`General`, `Proxy & Auth`, `Language`, `WebSocket`, `Exclusion Rules`) لسهولة التصفح والتوسع ودعم العربية.
  - مساحة المحتوى مقسمة لحاويات هادئة (`Performance & Connections`, `Storage & File Organization`).

### 4.7 النوافذ المصغرة والويدجت (`Mini Windows & Desktop Widget`)
- **النسخ التوضيحية:**
  - Dark (EN): `screens/desktop-mini-windows/DesktopMiniWindows.html`
  - Light (EN): `screens/desktop-mini-windows-light/DesktopMiniWindowsLight.html`
  - Dark (AR RTL): `screens/desktop-mini-windows-ar/DesktopMiniWindowsAr.html`
- **الحالات المشمولة:**
  1. **أيقونة الويدجت على سطح المكتب:** إعادة استخدام نفس أيقونة تطبيق الأندرويد المربعة منحنية الحواف (Squircle — مرفقة للتنفيذ مباشرة) مع شارة توضح **عدد النوافذ المصغرة المفتوحة** (وليس عدد التحميلات النشطة).
  2. **قائمة التحميلات المفتوحة (Open Downloads Switcher).**
  3. **النافذة المصغرة في وضع التحميل النشط** (شريط التبويبات العلوي، شريط التقدم، السرعة، اختيار ملفات التورنت، وأزرار التحكم).
  4. **نافذة معلومات ملف التورنت قبل البدء (`Download File Info`).**
  5. **إشعار اكتمال التحميل (`Download Complete`).**
  6. **نافذة الخصائص واستبدال الرابط (`Properties & Replace URL`).**
  7. **شريط التحديد المتعدد العائم (`Multi-Select Bar`) ورسالة تأكيد إغلاق كل النوافذ.**

---

## 5. قواعد تنفيذية مهمة للمطور (Implementation Guidelines)
1. **منع التكدس البصري:** لا تضف صناديق أيقونات بجانب عناوين الأقسام، ولا تضف حدوداً (`border`) على الأزرار الثانوية ذات الخلفية اللونية (`surface-container-high`)، ولا تستخدم `backdrop-blur`.
2. **منحنيات السرعة:** استخدم دائماً منحنيات **Cubic Bezier** ناعمة مع عرض مسار كل شبكة بلونها المميز عند تفعيل Multi-WAN.
3. **نظام الشبكة والخطوط:** الالتزام بمسافات مضاعفات `4px` واستخدام `tabular-nums` في كل الأرقام لمنع اهتزاز الواجهة أثناء تحديث السرعة.
4. **التوطين (RTL):** عند التبديل إلى `AR`، ينعكس اتجاه الشريط الجانبي وقائمة الإعدادات مع بقاء الأرقام والروابط وشارات الامتدادات (`LTR`) واضحة.
