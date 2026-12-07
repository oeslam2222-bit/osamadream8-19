import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Boxes,
  Building,
  CalendarCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Clock,
  Cloud,
  Coins,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  HelpCircle,
  History,
  Info,
  Layers,
  MapPin,
  Package,
  QrCode,
  Receipt,
  RotateCcw,
  Scale,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Tag,
  Target,
  Truck,
  UserCheck,
  Users,
  Wifi,
  WifiOff,
  XCircle,
  Zap
} from 'lucide-react';
import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import '../styles/workflow-guide.css';

interface SystemWorkflowGuideProps {
  onNavigateToTab?: (tab: string) => void;
}

export const SystemWorkflowGuide: React.FC<SystemWorkflowGuideProps> = ({ onNavigateToTab }) => {
  const { currentUser } = useApp();
  const [activeWorkflowStep, setActiveWorkflowStep] = useState<number>(1);
  const [openFaq, setOpenFaq] = useState<number | null>(null);

  const workflowSteps = [
    {
      step: 1,
      id: 'step-pending',
      title: '1. حجز الطلبية (قيد مراجعة المشرف)',
      subtitle: 'إنشاء الفاتورة من المندوب في موقع العميل',
      executedBy: 'مندوب المبيعات (Sales Rep)',
      badge: 'قيد مراجعة المشرف',
      badgeColor: 'bg-[var(--app-warn-tint)] text-[var(--app-warn-text)] border-[var(--app-warn-line)]',
      icon: Receipt,
      iconBg: 'bg-[var(--app-warn)] text-slate-950',
      summary: 'يقوم المندوب باختيار العميل والأصناف المطلوبة وتحديد نوع الدفع (كاش / آجل) ثم يضغط "حجز واعتماد الطلبية".',
      whatHappens: [
        'يقوم النظام بحجز الكميات مؤقتاً كـ (Pending) لحماية الأصناف من البيع المزدوج لمندوب آخر.',
        'يتم إرسال إشعار فوري لصفحة ولوحة المشرف التابع له المندوب.',
        'تبقى الفاتورة برقم مؤقت قيد المراجعة ولا تصرف من رصيد المخزن الفعلي حتى يعتمدها المشرف.',
        'إذا كان المندوب بدون إنترنت (Offline)، يتم حفظ الفاتورة محلياً والمزامنة فور عودة الشبكة.'
      ],
      tip: 'لا تقلق من انقطاع الإنترنت؛ الفاتورة تُحفظ في ذاكرة الموبايل فوراً.'
    },
    {
      step: 2,
      id: 'step-approved',
      title: '2. الاعتماد (مرحلتان)',
      subtitle: 'المشرف أو مدير الفرع ← الإدارة',
      executedBy: 'مشرف القطاع أو مدير الفرع، ثم الإدارة',
      badge: 'معتمدة ومصروفة من المخزن',
      badgeColor: 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] border-[var(--app-ok-line)]',
      icon: CheckCircle2,
      iconBg: 'bg-[var(--app-ok)] text-white',
      summary: 'يراجع المشرف أو مدير الفرع الطلبية ويحيلها للإدارة (في انتظار اعتماد الإدارة)، ثم تعتمدها الإدارة نهائياً فتصبح (معتمدة ومصروفة من المخزن). لسه مفيش تنسيق منفصل مع المخازن في المرحلة ده.',
      whatHappens: [
        'المرحلة 1 — المشرف أو مدير الفرع (أي منهما): مراجعة الطلبية وإحالتها للإدارة.',
        'المرحلة 2 — الإدارة: الاعتماد النهائي → «معتمدة ومصروفة من المخزن».',
        'بعد الاعتماد النهائي تُخصم الكميات ويُوثّق اسم المعتمد وتوقيت الاعتماد في سجل التدقيق.'
      ],
      tip: 'مشرف أو مدير الفرع بيحرّك الطلب ويتابعه في المرحلة الأولى، والإدارة بتعتمد بعده — من غير مرحلة مخزن منفصلة لحد ما يتم التنسيق مع المخازن.'
    },
    {
      step: 3,
      id: 'step-prep',
      title: '3. تجهيز الشحنة والتعبئة (جاري التجهيز)',
      subtitle: 'تجهيز الكراتين في المخزن وتحميل سيارة التوزيع',
      executedBy: 'أمين المخزن / المشرف / مسؤول التجهيز',
      badge: 'جاري التجهيز',
      badgeColor: 'bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] border-[var(--app-navy-line)]',
      icon: Package,
      iconBg: 'bg-[var(--app-navy)] text-white',
      summary: 'بعد الاعتماد، يقوم فريق المخزن بفرز البضاعة من الأرفف وطباعة إذن التحميل لسيارة التوزيع.',
      whatHappens: [
        'تتحول الحالة إلى (جاري التجهيز) لتوضيح أن الشحنة قيد التعبئة.',
        'تجهيز بوليصة الشحن مع سائق خط السير المحدد لكل منطقة ومندوب.',
        'إشعار المندوب بأن الطلبية جاهزة للخروج في خط السير.'
      ],
      tip: 'يمكن طباعة الفاتورة بحجم كاشير حراري 80mm أو A4 رسمي لتسليمها مع السائق.'
    },
    {
      step: 4,
      id: 'step-delivered',
      title: '4. تسليم العميل والتحصيل (تم التسليم للعميل)',
      subtitle: 'استلام البضاعة وتوريد النقدية أو تسجيل الآجل',
      executedBy: 'مندوب المبيعات / مسؤول التوزيع',
      badge: 'تم التسليم للعميل',
      badgeColor: 'bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] border-[var(--app-navy-line)]',
      icon: Truck,
      iconBg: 'bg-[var(--app-navy)] text-white',
      summary: 'وصول الشحنة للعميل ومراجعة البضاعة والتوقيع على إيصال الاستلام وتحصيل القيمة المالية.',
      whatHappens: [
        'تأكيد استلام العميل وتحويل الحالة إلى (تم التسليم).',
        'ترحيل المبلغ المقبوض كاش إلى عهدة المندوب أو تقييد المبلغ الآجل في كشف حساب العميل.',
        'إمكانية إرسال نسخة إلكترونية بصيغة PDF وفاتورة إلكترونية عبر WhatsApp للعميل مباشرة.'
      ],
      tip: 'يستطيع المندوب مشاركة الفاتورة عبر واتساب بضغطة زر واحدة دون الحاجة لأوراق.'
    },
    {
      step: 5,
      id: 'step-cancel-return',
      title: '5. مسار الإلغاء والمرتجع (اعتذار العميل أو المرتجع)',
      subtitle: 'إعادة البضاعة فورياً للمخزن وتوثيق أسباب الإلغاء',
      executedBy: 'مشرف القطاع / مدير الفرع / الأدمن',
      badge: 'ملغاة / مرتجع',
      badgeColor: 'bg-[var(--app-risk-tint)] text-[var(--app-risk-text)] border-[var(--app-risk-line)]',
      icon: RotateCcw,
      iconBg: 'bg-[var(--app-risk)] text-white',
      summary: 'في حالة اعتذار العميل عن الاستلام (لظروف سيولة، خطأ في الأصناف، إلغاء الموعد)، يقوم المشرف برفض الطلبية أو تسجيل المرتجع.',
      whatHappens: [
        'إعادة فورية للمخزون: يقوم النظام تلقائياً بإرجاع كامل كميات الفاتورة إلى الرصيد المتاح للفرع.',
        'إلغاء المديونية من حساب العميل وعدم احتسابها ضمن مبيعات المندوب المحققة.',
        'توثيق سبب الإلغاء نصياً (مثل: اعتذار العميل لظروف سيولة طارئة) واسم المشرف وتاريخ الإلغاء بالثانية في سجل العمليات.',
        'عدم إمكانية صرف الفاتورة مرة أخرى لضمان النزاهة المحاسبية.'
      ],
      tip: 'النظام يحمي المخزن بنسبة 100%؛ لن تضيع أي قطعة عند الإلغاء أو المرتجع.'
    }
  ];

  const rolesMatrix = [
    {
      role: 'مندوب المبيعات (Sales Rep)',
      color: 'border-[var(--app-ok-line)] bg-[var(--app-ok-tint)] text-[var(--app-ok-text)]',
      badge: 'bg-[var(--app-ok-tint)] text-[var(--app-ok-text)]',
      abilities: [
        'تصفح كتالوج الأصناف بالصور والأسعار والرصيد المتاح.',
        'إنشاء فواتير وحجز طلبيات العملاء نقداً أو بالآجل.',
        'تسجيل الزيارات الميدانية بتثبيت GPS ومتابعة «خطتي اليوم» من خطة المناطق.',
        'متابعة فواتيره الخاصة وحالات اعتمادها (قيد المراجعة / معتمدة / ملغاة).',
        'مشاركة الفواتير الإلكترونية مع العملاء عبر الواتساب والـ PDF.',
        'العمل بدون إنترنت (Offline Mode) مع المزامنة التلقائية.'
      ],
      cannot: [
        'لا يستطيع اعتماد أو صرف المخزون بنفسه دون موافقة المشرف.',
        'لا يستطيع رفع الطلبية إلى Dynamics 365 — زر الرفع للإدارة والمطورين فقط.',
        'لا يستطيع تعديل أرصدة المخازن أو توريدات المصنع.',
        'لا يستطيع رؤية فواتير أو أرقام مناديب الفروع الأخرى.'
      ]
    },
    {
      role: 'مشرف قطاع المناديب (Supervisor)',
      color: 'border-[var(--app-navy-line)] bg-[var(--app-navy-tint)] text-[var(--app-navy-text)]',
      badge: 'bg-[var(--app-navy-tint)] text-[var(--app-navy-text)]',
      abilities: [
        'مراجعة فواتير المناديب التابعين له واعتماد صرف البضاعة.',
        'رفض أو إلغاء الطلبيات مع توثيق السبب وإرجاع المخزون آلياً.',
        'تسجيل مرتجعات المبيعات وإعادة الكميات للرصيد الصالح للبيع.',
        'متابعة زيارات مناديبه وخريطة التغطية وتحليلات المناطق.',
        'متابعة مستهدفات المبيعات اليومية والشهرية لقطاعه.',
        'الاطلاع على حركة المخزون وسجل تدقيق العمليات (Audit Log).'
      ],
      cannot: [
        'لا يستطيع رفع الطلبية إلى Dynamics 365 (زر الرفع للإدارة والمطورين فقط).',
        'لا يستطيع حذف مستخدمين أو تغيير إعدادات الربط السحابي العام.'
      ]
    },
    {
      role: 'مشرف / مدير الفرع (Branch Supervisor)',
      color: 'border-[var(--app-navy-line)] bg-[var(--app-navy-tint)] text-[var(--app-navy-text)]',
      badge: 'bg-[var(--app-navy-tint)] text-[var(--app-navy-text)]',
      abilities: [
        'إدارة كامل مخزون الفرع (توريدات المصنع، تسويات الجرد، التحويلات).',
        'اعتماد كافة فواتير المناديب والمشرفين في الفرع.',
        'استيراد وتصدير الشيتات ومطابقة المخزون مع فواتير الشراء.',
        'تفعيل واعتماد حسابات المناديب الجدد للفرع.'
      ],
      cannot: [
        'التعديل على الفروع الأخرى إلا إذا كان مصرحاً له من الإدارة.'
      ]
    },
    {
      role: 'المطور والمسؤول العام (Admin & Developer)',
      color: 'border-[var(--app-warn)] bg-[var(--app-warn-tint)] text-[var(--app-warn-text)]',
      badge: 'bg-[var(--app-warn-tint)] text-[var(--app-warn-text)]',
      abilities: [
        'صلاحيات غير مقيدة (Super Admin) على كافة الفروع والقطاعات.',
        'رفع أوامر البيع المعتمدة إلى Dynamics 365 بزر واحد ومتابعة تتبّعها وفاتوراتها.',
        'إدارة قاعدة البيانات والمزامنة مع Supabase وبرامج الحسابات (ERP).',
        'تفعيل حسابات المستخدمين الجدد وتحديد أدوارهم ومشرفيهم.',
        'مسح أو تصدير سجلات التدقيق والتقارير المالية الشاملة.'
      ],
      cannot: []
    }
  ];

  const faqs = [
    {
      q: 'ماذا يحدث للمخزون إذا قمت بإلغاء فاتورة معتمدة أو إذا اعتذر العميل؟',
      a: 'يقوم النظام فوراً بإلغاء الخصم وإرجاع كامل كميات الفاتورة تلقائياً إلى رصيد المخزن المتاح، مع توثيق سبب الاعتذار واسم المشرف المنفذ وتوقيت العملية في سجل التدقيق Audit Log.'
    },
    {
      q: 'هل يمكن للمندوب البيع بالآجل وما هو الضابط في ذلك؟',
      a: 'نعم، يمكن للمندوب اختيار نوع الدفع "آجل" وتحديد اسم العميل، ولكن الفاتورة تذهب للمشرف كـ (قيد مراجعة المشرف) لفحص حد الائتمان وسجل سداد العميل قبل اعتماد وصرف البضاعة.'
    },
    {
      q: 'كيف يعمل البرنامج إذا انقطع الإنترنت لدى المندوب في الشارع؟',
      a: 'البرنامج مجهز بتقنية PWA وذاكرة محلية مشفرة؛ يستطيع المندوب عمل الفواتير وحجزها أوفلاين بالكامل، وبمجرد عودة الإنترنت تظهر علامة "متصل" ويقوم النظام بمزامنة كافة الطلبيات تلقائياً مع السيرفر دون فقدان أي بيانات.'
    },
    {
      q: 'كيف نضمن عدم بيع صنف واحد لمندوبين في نفس اللحظة؟',
      a: 'فور قيام المندوب بالضغط على "حجز الطلبية"، يقوم النظام بحجز الكمية المطلوبة فورياً (Pending Reserved Quantity) وخصمها من الرصيد المتاح للبيع، بحيث يرى بقية المناديب الكمية الحقيقية المتبقية فقط.'
    },
    {
      q: 'كيف يتم الربط مع الإكسل وجوجل شيتات وبرامج المحاسبة (ERP)؟',
      a: 'يوفر النظام تصدير فواتير إلكترونية معتمدة بصيغة Excel / CSV، مع إمكانية استيراد شيتات المنتجات والمخزون بضغطة زر واحدة من قسم "شيتات الإكسل" وربط Supabase والمحاسبة من وحدة المطور.'
    },
    {
      q: 'متى تُرفع الطلبية إلى Dynamics 365 ومن يضغط زر الرفع؟',
      a: 'بعد اكتمال الاعتمادين فقط (المشرف أو مدير الفرع ثم الإدارة)، ويُضغط زر "رفع إلى Dynamics 365" من الإدارة (admin) والمطورين (developer) — وليس للمندوب ولا المشرف ولا مدير الفرع. الرفع يُنشئ أمر بيع فعلي برقم Sales Order، ولذلك فهو محاط ببوابات تحقق صارمة.'
    },
    {
      q: 'هل السعر الظاهر للعميل هو السعر النهائي المعتمد؟',
      a: 'لا — الأسعار المعروضة للمندوب والعميل مرجعية/تقديرية من التطبيق، والسعر والإجمالي النهائيان يقررهما Dynamics 365 بعد إنشاء أمر البيع (priceSource = dynamics)، ويظهر أي فرق بين السعرين بوضوح في مراجعة الفاتورة.'
    },
    {
      q: 'إزاي أسجل زيارة ميدانية ومن يشاهد تقريرها؟',
      a: 'من تاب "الزيارات" أو من بروفايل العميل بضغطة "تسجيل زيارة" مع تثبيت GPS للإثبات. المشرف يشاهد لوحة الزيارات وخريطة التغطية (الفرع ← المندوب ← المحافظة ← المنطقة) وتحليلات المناطق، بينما يرى المندوب "خطتي اليوم" من خطة المناطق اليومية.'
    },
    {
      q: 'هل الزيارات وأوامر البيع بيشتغلوا بدون إنترنت؟',
      a: 'نعم — التطبيق يعمل كـ PWA بذاكرة محلية مشفرة؛ الزيارة أو الطلبية تُحفظ فورًا في الموبايل وتُزامن تلقائيًا مع عودة الشبكة، وعلامة "متصل" في الشريط العلوي هي التأكيد على اكتمال المزامنة دون فقدان أي بيانات.'
    }
  ];

  /* ═══════════════════════════════════════════════════════════
     مميزات المنظومة — خريطة سريعة لكل شاشة مع شارات «جديد»
     ═══════════════════════════════════════════════════════════ */
  const features: { tab: string; title: string; desc: string; icon: React.ElementType; color: string; isNew?: boolean }[] = [
    { tab: 'invoices', title: 'أوامر البيع والاعتمادات', desc: 'اعتماد مزدوج (مشرف ← إدارة) ورفع إلى Dynamics 365', icon: Receipt, color: '#2563eb', isNew: true },
    { tab: 'visits', title: 'الزيارات الميدانية', desc: 'خطة مناطق يومية + تثبيت GPS + تحليلات التغطية', icon: MapPin, color: '#059669', isNew: true },
    { tab: 'catalog', title: 'كتالوج الأصناف', desc: 'صور وأسعار ورصيد متاح لحظيًا لكل صنف', icon: Boxes, color: '#7c3aed' },
    { tab: 'all_customers', title: 'قاعدة العملاء', desc: 'بروفايل كامل + حد ائتمان + تحليل مديونية', icon: Users, color: '#0d9488' },
    { tab: 'collection', title: 'التحصيل والمتأخرات', desc: 'متابعة المتأخرات + توقعات سداد شهرية', icon: Coins, color: '#d97706' },
    { tab: 'returns', title: 'المرتجعات الموحدة', desc: 'مرتجعات بإدارة المشرف وإرجاع آلي للمخزون', icon: RotateCcw, color: '#dc2626' },
    { tab: 'targets', title: 'التارجت والمحققات', desc: 'مستهدفات لكل مندوب ومتابعة نسبة الإنجاز', icon: Target, color: '#ea580c' },
    { tab: 'offers', title: 'العروض والخصومات', desc: 'خصومات تُطبق تلقائيًا على الفاتورة', icon: Tag, color: '#db2777' },
    { tab: 'excel', title: 'شيتات الإكسل', desc: 'ربط Google Sheets مباشر + استيراد وتصدير', icon: FileSpreadsheet, color: '#16a34a' },
    { tab: 'legal_advisor', title: 'الشؤون القانونية', desc: 'ملفات تحصيل قضائي وإنذارات وضمانات', icon: Scale, color: '#0f766e' },
    { tab: 'pending_sync', title: 'المزامنة والأوفلاين', desc: 'PWA + مزامنة تلقائية فور عودة الشبكة', icon: Wifi, color: '#475569' },
  ];

  /* ═══════════════════════════════════════════════════════════
     مسار الزيارات الميدانية (4 مراحل)
     ═══════════════════════════════════════════════════════════ */
  const visitsFlow = [
    {
      n: 1,
      title: 'خطة المناطق اليومية',
      icon: ClipboardList,
      desc: 'المشرف أو الإدارة يحدد لكل مندوب أيام المحافظات والمناطق الثابتة، والمندوب يفتح تاب الزيارات فيشوف «خطتي اليوم» جاهزة بالترتيب.'
    },
    {
      n: 2,
      title: 'التسجيل بالميدان',
      icon: MapPin,
      desc: 'زر «تسجيل زيارة جديدة» من تاب الزيارات أو من بروفايل العميل، مع تثبيت GPS للإثبات — ويشتغل بدون إنترنت والمزامنة تلقائيًا.'
    },
    {
      n: 3,
      title: 'نتائج الزيارة والتنفيذ',
      icon: CalendarCheck,
      desc: 'تحصيل، أو طلبية جديدة، أو مرتجع، أو ملاحظات وصور — كله موثّق باسم المندوب ووقته وموقعه في سجل واحد.'
    },
    {
      n: 4,
      title: 'التغطية والتحليلات',
      icon: BarChart3,
      desc: 'خريطة التغطية (الفرع ← المندوب ← المحافظة ← المنطقة) + تحليلات المناطق + نسبة التنفيذ اليومية للمشرفين.'
    }
  ];

  /* ═══════════════════════════════════════════════════════════
     رفع سيلز أورد على Microsoft Dynamics 365 (6 مراحل)
     ═══════════════════════════════════════════════════════════ */
  const d365Stages = [
    { n: 1, title: 'حجز الطلبية (المندوب)', icon: Receipt, desc: 'نسخة مبدئية بأسعار مرجعية — ليست فاتورة رسمية بعد.' },
    { n: 2, title: 'مراجعة المشرف / مدير الفرع', icon: UserCheck, desc: 'المرحلة 1/2: التأكد من العميل والأصناف والوحدة والكمية والسعر.' },
    { n: 3, title: 'اعتماد الإدارة', icon: ShieldCheck, desc: 'المرحلة 2/2: شرط أساسي — ممنوع أي رفع قبل الاعتماد النهائي.' },
    { n: 4, title: 'زر الرفع (إدارة فقط)', icon: Cloud, desc: 'زر واحد «رفع إلى Dynamics 365» — للإدارة والمطورين فقط.' },
    { n: 5, title: 'إنشاء أمر البيع', icon: FileCheck2, desc: 'Dynamics ينشئ Sales Order فعليًا ويرجع رقم الأمر — ومعرّف requestId يمنع أي تكرار.' },
    { n: 6, title: 'التتبّع والفاتورة', icon: History, desc: 'تتبّع الحالة open ← delivered ← invoiced، ثم الفاتورة الرسمية من Dynamics برقمها وتواريخها.' }
  ];

  const d365Facts = [
    { k: 'السعر النهائي', v: 'من Dynamics 365 — التطبيق يعرض أسعارًا مرجعية فقط، وأي فرق يظهر بوضوح في المراجعة.' },
    { k: 'الفاتورة الرسمية', v: 'لا تُعتمد كفاتورة رسمية إلا بعد صدورها من Dynamics؛ قبلها نسخة مبدئية للعميل فقط.' },
    { k: 'المرتجعات', v: 'التطبيق لا يرفع المرتجعات إلى Dynamics — تُسجّل يدويًا هناك لأن فلو المرتجعات غير مفعّل.' },
    { k: 'عند الفشل', v: 'حالة SyncFailed مع سبب الخطأ وإعادة محاولة — ومعرّف الطلب الفريد يمنع إنشاء أمر مكرر.' }
  ];

  return (
    <div className="tantawy-screen wg-page space-y-4 sm:space-y-6 pb-16">
      
      {/* Header Banner */}
      <div className="ds-pagehead wg-hd">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="wg-hico">
              <FileCheck2 className="w-7 h-7" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white">
                  دليل دورة العمل وتشغيل منظومة دريم طنطاوي
                </h1>
                <span className="hidden sm:inline-block text-[11px] px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-400/40 font-bold">
                  Workflow Guide
                </span>
                <span className="hidden lg:inline-block text-[11px] px-2.5 py-0.5 rounded-full bg-teal-500/20 text-teal-300 border border-teal-400/40 font-bold">
                  تحديث 12/2026
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-300 mt-1">
                شرح تفصيلي لدورة حياة أمر البيع من حجز المندوب إلى الاعتماد المزدوج ثم رفعه إلى Microsoft Dynamics 365،
                إضافة إلى مسار الزيارات الميدانية وخريطة التغطية، وكل مميزات المنظومة في دليل واحد.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onNavigateToTab && (
              <button
                onClick={() => onNavigateToTab('catalog')}
                className="wg-cta"
              >
                <Boxes className="w-4 h-4" />
                <span>بدء عمل فاتورة جديدة</span>
              </button>
            )}
          </div>
        </div>

        {/* Quick Progress Indicator Bar */}
        <div className="wg-steps">
          {workflowSteps.map((step) => {
            const Icon = step.icon;
            const isSelected = activeWorkflowStep === step.step;
            return (
              <button
                key={step.step}
                onClick={() => setActiveWorkflowStep(step.step)}
                className={`wg-step wg-step--${step.step} ${isSelected ? 'is-on' : ''}`}
              >
                <div className="flex items-center justify-between">
                  <span className="wg-step__n">
                    خطوة {step.step}
                  </span>
                  <Icon className="w-4 h-4" />
                </div>
                <div className="wg-step__t">{step.badge}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Interactive Step Details Card */}
      {(() => {
        const current = workflowSteps.find((s) => s.step === activeWorkflowStep) || workflowSteps[0];
        const Icon = current.icon;
        return (
          <div className={`wg-card wg-tone--${current.step} space-y-4`}>
            
            {/* Step Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <div className="wg-ico">
                  <Icon className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg sm:text-xl font-black text-slate-900">{current.title}</h2>
                    <span className={`text-xs px-2.5 py-0.5 rounded-full border font-bold ${current.badgeColor}`}>
                      {current.badge}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">{current.subtitle}</p>
                </div>
              </div>

              <div className="wg-by">
                <UserCheck className="w-4 h-4 text-[var(--app-warn-text)] shrink-0" />
                <div className="text-xs">
                  <span className="text-slate-500">المنفذ للخطوة: </span>
                  <strong className="text-slate-900 font-black">{current.executedBy}</strong>
                </div>
              </div>
            </div>

            {/* Summary Box */}
            <div className="wg-sum text-xs sm:text-sm leading-relaxed">
              <div className="font-black text-[var(--app-warn-text)] mb-1 flex items-center gap-1.5">
                <Info className="w-4 h-4 text-[var(--app-warn-text)]" />
                <span>ملخص الإجراء:</span>
              </div>
              {current.summary}
            </div>

            {/* Action Details Grid */}
            <div className="space-y-3">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Zap className="w-4 h-4 text-[var(--app-warn-text)]" />
                <span>ماذا يحدث في النظام والمخزون خلال هذه المرحلة؟</span>
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {current.whatHappens.map((item, idx) => (
                  <div key={idx} className="wg-item text-xs leading-relaxed">
                    <CheckCircle2 className="w-4 h-4 text-[var(--app-ok-text)] shrink-0 mt-0.5" />
                    <span>{item}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Pro Tip Box */}
            <div className="wg-tip text-xs">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-5 h-5 text-[#d97706] shrink-0" />
                <div>
                  <span className="text-[#d97706] font-black">ملاحظة أمان وتشغيل: </span>
                  <span className="text-slate-200">{current.tip}</span>
                </div>
              </div>
              
              <div className="flex items-center gap-1 shrink-0">
                <button
                  disabled={activeWorkflowStep === 1}
                  onClick={() => setActiveWorkflowStep((p) => Math.max(1, p - 1))}
                  className="wg-nav wg-nav--prev"
                >
                  السابق
                </button>
                <button
                  disabled={activeWorkflowStep === workflowSteps.length}
                  onClick={() => setActiveWorkflowStep((p) => Math.min(workflowSteps.length, p + 1))}
                  className="wg-nav wg-nav--next"
                >
                  التالي
                </button>
              </div>
            </div>

          </div>
        );
      })()}

      {/* Visual Lifecycle Flowchart */}
      <div className="wg-card wg-card--flow hidden md:block space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-[var(--app-warn-text)]" />
            <h2 className="text-base sm:text-lg font-black text-slate-900">
              المخطط البصري لمسارات الفاتورة والمخزون
            </h2>
          </div>
          <span className="text-xs text-slate-500">اضغط على أي مرحلة للتفاصيل</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 pt-2">
          
          {/* Box 1 */}
          <div
            onClick={() => setActiveWorkflowStep(1)}
            className={`p-4 rounded-2xl border text-center space-y-2 cursor-pointer transition transform hover:-translate-y-0.5 ${
              activeWorkflowStep === 1 ? 'border-[var(--app-warn)] bg-[var(--app-warn-tint)] shadow-md ring-2 ring-[var(--app-warn)]' : 'border-slate-200 bg-slate-50 hover:bg-white'
            }`}
          >
            <div className="w-10 h-10 rounded-xl bg-[var(--app-warn-tint)] text-[var(--app-warn-text)] mx-auto flex items-center justify-center font-black">
              1
            </div>
            <div className="font-black text-xs text-slate-900">حجز الطلبية</div>
            <span className="text-[10px] px-2 py-0.5 bg-[var(--app-warn-tint)] text-[var(--app-warn-text)] rounded font-bold">
              قيد مراجعة المشرف
            </span>
            <p className="text-[11px] text-slate-500">حجز معلق لمنع البيع المزدوج</p>
          </div>

          {/* Box 2 */}
          <div
            onClick={() => setActiveWorkflowStep(2)}
            className={`p-4 rounded-2xl border text-center space-y-2 cursor-pointer transition transform hover:-translate-y-0.5 ${
              activeWorkflowStep === 2 ? 'border-[var(--app-ok)] bg-[var(--app-ok-tint)] shadow-md ring-2 ring-[var(--app-ok)]' : 'border-slate-200 bg-slate-50 hover:bg-white'
            }`}
          >
            <div className="w-10 h-10 rounded-xl bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] mx-auto flex items-center justify-center font-black">
              2
            </div>
            <div className="font-black text-xs text-slate-900">مرحلتان للاعتماد</div>
            <span className="text-[10px] px-2 py-0.5 bg-[var(--app-ok-tint)] text-[var(--app-ok-text)] rounded font-bold">
              معتمدة ومصروفة من المخزن
            </span>
            <p className="text-[11px] text-slate-500">مشرف أو مدير فرع ← إدارة</p>
          </div>

          {/* Box 3 */}
          <div
            onClick={() => setActiveWorkflowStep(3)}
            className={`p-4 rounded-2xl border text-center space-y-2 cursor-pointer transition transform hover:-translate-y-0.5 ${
              activeWorkflowStep === 3 ? 'border-[var(--app-navy)] bg-[var(--app-navy-tint)] shadow-md ring-2 ring-[var(--app-navy)]' : 'border-slate-200 bg-slate-50 hover:bg-white'
            }`}
          >
            <div className="w-10 h-10 rounded-xl bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] mx-auto flex items-center justify-center font-black">
              3
            </div>
            <div className="font-black text-xs text-slate-900">تجهيز المخزن</div>
            <span className="text-[10px] px-2 py-0.5 bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] rounded font-bold">
              جاري التجهيز
            </span>
            <p className="text-[11px] text-slate-500">تعبئة وطباعة بوليصة التحميل</p>
          </div>

          {/* Box 4 */}
          <div
            onClick={() => setActiveWorkflowStep(4)}
            className={`p-4 rounded-2xl border text-center space-y-2 cursor-pointer transition transform hover:-translate-y-0.5 ${
              activeWorkflowStep === 4 ? 'border-[var(--app-navy)] bg-[var(--app-navy-tint)] shadow-md ring-2 ring-[var(--app-navy)]' : 'border-slate-200 bg-slate-50 hover:bg-white'
            }`}
          >
            <div className="w-10 h-10 rounded-xl bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] mx-auto flex items-center justify-center font-black">
              4
            </div>
            <div className="font-black text-xs text-slate-900">التسليم والتحصيل</div>
            <span className="text-[10px] px-2 py-0.5 bg-[var(--app-navy-tint)] text-[var(--app-navy-text)] rounded font-bold">
              تم التسليم
            </span>
            <p className="text-[11px] text-slate-500">تحصيل كاش أو قيد آجل</p>
          </div>

          {/* Box 5 (Return/Cancel) */}
          <div
            onClick={() => setActiveWorkflowStep(5)}
            className={`p-4 rounded-2xl border text-center space-y-2 cursor-pointer transition transform hover:-translate-y-0.5 ${
              activeWorkflowStep === 5 ? 'border-[var(--app-risk)] bg-[var(--app-risk-tint)] shadow-md ring-2 ring-[var(--app-risk)]' : 'border-slate-200 bg-slate-50 hover:bg-white'
            }`}
          >
            <div className="w-10 h-10 rounded-xl bg-[var(--app-risk-tint)] text-[var(--app-risk-text)] mx-auto flex items-center justify-center font-black">
              5
            </div>
            <div className="font-black text-xs text-slate-900">مسار الإلغاء والمرتجع</div>
            <span className="text-[10px] px-2 py-0.5 bg-[var(--app-risk-tint)] text-[var(--app-risk-text)] rounded font-bold">
              اعتذار / مرتجع
            </span>
            <p className="text-[11px] text-slate-500">إرجاع آلي فوري لرصيد المخزن</p>
          </div>

        </div>
      </div>

      {/* ═══════════════ رفع سيلز أورد على Microsoft Dynamics 365 ═══════════════ */}
      <div className="wg-card wg-tone--d365 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <Cloud className="w-5 h-5 text-[var(--app-warn-text)]" />
            <div>
              <h2 className="text-base sm:text-lg font-black text-slate-900">
                حجز السيلز أورد على Microsoft Dynamics 365
              </h2>
              <p className="text-xs text-slate-500">من حجز المندوب إلى أمر بيع فعلي برقم Sales Order — ببوابات تحقق صارمة</p>
            </div>
          </div>
          {onNavigateToTab && (
            <button onClick={() => onNavigateToTab('invoices')} className="wg-cta self-start">
              <Receipt className="w-4 h-4" />
              <span>فتح أوامر البيع</span>
            </button>
          )}
        </div>

        {/* Warning — الرفع يُنشئ أمرًا فعليًا */}
        <div className="wg-d365-warn">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-[13px] leading-relaxed">
            <span className="font-black">تنبيه مصيري: </span>
            الرفع إلى Dynamics 365 يُنشئ أمر بيع فعلي هناك — لا ترفع أي طلبية قبل التأكد النهائي من العميل والأصناف
            والوحدة والكمية والسعر. الاعتماد النهائي (مشرف/مدير فرع ← إدارة) شرط مسبق لا يُتجاوز.
          </div>
        </div>

        {/* مراحل الرفع الست */}
        <div className="space-y-3">
          <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
            <Zap className="w-4 h-4 text-[var(--app-warn-text)]" />
            <span>مسار الرفع إلى Dynamics 365 — 6 مراحل</span>
          </h3>
          <div className="wg-pipe">
            {d365Stages.map((s) => {
              const Icon = s.icon;
              return (
                <div key={s.n} className="wg-stage">
                  <div className="wg-stage__hd">
                    <span className="wg-stage__n">{s.n}</span>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="wg-stage__t">{s.title}</div>
                  <p className="wg-stage__d">{s.desc}</p>
                </div>
              );
            })}
          </div>
        </div>

        {/* حقائق التكامل */}
        <div className="wg-facts">
          {d365Facts.map((f) => (
            <div key={f.k} className="wg-fact">
              <div className="wg-fact__k">{f.k}</div>
              <div className="wg-fact__v">{f.v}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ═══════════════ مسار الزيارات الميدانية ═══════════════ */}
      <div className="wg-card wg-tone--visits space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <MapPin className="w-5 h-5 text-[var(--app-warn-text)]" />
            <div>
              <h2 className="text-base sm:text-lg font-black text-slate-900">
                مسار الزيارات الميدانية الجديد
              </h2>
              <p className="text-xs text-slate-500">من خطة المناطق اليومية إلى خريطة التغطية وتحليلات التنفيذ</p>
            </div>
          </div>
          {onNavigateToTab && (
            <button onClick={() => onNavigateToTab('visits')} className="wg-cta self-start">
              <MapPin className="w-4 h-4" />
              <span>فتح تاب الزيارات</span>
            </button>
          )}
        </div>

        <div className="wg-flow">
          {visitsFlow.map((s) => {
            const Icon = s.icon;
            return (
              <div key={s.n} className="wg-vstep">
                <div className="wg-vstep__hd">
                  <span className="wg-vstep__n">{s.n}</span>
                  <Icon className="w-4 h-4" />
                  {s.n < visitsFlow.length && <ArrowLeft className="w-3.5 h-3.5 wg-vstep__arrow" />}
                </div>
                <div className="wg-vstep__t">{s.title}</div>
                <p className="wg-vstep__d">{s.desc}</p>
              </div>
            );
          })}
        </div>

        <div className="wg-sum text-xs sm:text-sm leading-relaxed">
          <div className="font-black text-[var(--app-warn-text)] mb-1 flex items-center gap-1.5">
            <Info className="w-4 h-4 text-[var(--app-warn-text)]" />
            <span>لماذا الزيارات مهمة؟</span>
          </div>
          الزيارة الموثّقة بـGPS هي مصدر ثقة التحصيل والتارجت: تُظهر لمندوبه «خطتي اليوم» بالترتيب، وللمشرف نسبة
          التنفيذ اليومية ومناطق التغطية الناقصة — وكل زيارة ناجحة مدخل طبيعي لطلبية أو تحصيل جديد.
        </div>
      </div>

      {/* ═══════════════ مميزات المنظومة ═══════════════ */}
      <div className="wg-card wg-tone--feat space-y-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <Layers className="w-5 h-5 text-[var(--app-warn-text)]" />
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-900">
              مميزات المنظومة في نظرة واحدة
            </h2>
            <p className="text-xs text-slate-500">اضغط أي بطاقة للانتقال مباشرة إلى الشاشة</p>
          </div>
        </div>

        <div className="wg-feats pt-2">
          {features.map((f) => {
            const Icon = f.icon;
            return (
              <button
                key={f.tab}
                type="button"
                onClick={() => onNavigateToTab?.(f.tab)}
                className="wg-feat"
                style={{ '--fc': f.color } as React.CSSProperties}
              >
                <span className="wg-feat__top">
                  <span className="wg-feat__ico">
                    <Icon className="w-4 h-4" />
                  </span>
                  {f.isNew && <span className="wg-feat__new">جديد</span>}
                </span>
                <span className="wg-feat__t">{f.title}</span>
                <span className="wg-feat__d">{f.desc}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Role & Permissions Matrix */}
      <div className="wg-card wg-tone--role space-y-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <Users className="w-5 h-5 text-[var(--app-warn-text)]" />
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-900">
              جدول الصلاحيات وتوزيع المسؤوليات
            </h2>
            <p className="text-xs text-slate-500">من ينفذ كل مهمة داخل منظومة التوزيع</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          {rolesMatrix.map((rm, idx) => (
            <div key={idx} className={`wg-role p-4 sm:p-5 rounded-2xl border space-y-3 ${rm.color}`}>
              <div className="flex items-center justify-between">
                <h3 className="font-black text-sm text-slate-900">{rm.role}</h3>
                <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${rm.badge}`}>
                  صلاحية رسمية
                </span>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] font-black text-slate-700 block">ما يمكنه تنفيذه:</span>
                {rm.abilities.map((ab, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs text-slate-800">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--app-ok-text)] shrink-0" />
                    <span>{ab}</span>
                  </div>
                ))}
              </div>

              {rm.cannot.length > 0 && (
                <div className="space-y-1 pt-2 border-t border-slate-200/60">
                  <span className="text-[11px] font-black text-slate-500 block">القيود للحماية والنزاهة:</span>
                  {rm.cannot.map((cn, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs text-slate-600">
                      <XCircle className="w-3.5 h-3.5 text-[var(--app-risk-text)] shrink-0" />
                      <span>{cn}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Frequently Asked Questions (FAQ) Accordion */}
      <div className="wg-card wg-tone--faq space-y-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <HelpCircle className="w-5 h-5 text-[var(--app-warn-text)]" />
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-900">
              الأسئلة الشائعة حول الفواتير وDynamics 365 والزيارات
            </h2>
            <p className="text-xs text-slate-500">إجابات مباشرة على استفسارات فريق المبيعات والمشرفين والإدارة</p>
          </div>
        </div>

        <div className="space-y-2.5 pt-2">
          {faqs.map((faq, idx) => {
            const isOpen = openFaq === idx;
            return (
              <div
                key={idx}
                className="wg-faq"
              >
                <button
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                  className="wg-faq-q"
                >
                  <span className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-lg bg-[var(--app-warn-tint)] text-[var(--app-warn-text)] text-xs flex items-center justify-center font-black shrink-0">
                      ؟
                    </span>
                    <span>{faq.q}</span>
                  </span>
                  {isOpen ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
                </button>

                {isOpen && (
                  <div className="wg-faq-a text-xs sm:text-sm leading-relaxed">
                    {faq.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

    </div>
  );
};
