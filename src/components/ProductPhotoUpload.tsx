import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { Product } from '../types';
import { Upload, Image as ImageIcon, RefreshCw, CheckCircle2, X, AlertTriangle } from 'lucide-react';
import { uploadProductPhoto, normalizeCloudinaryConfig } from '../services/cloudinaryService';

interface ProductPhotoUploadProps {
  product: Product;
  onPhotoUploaded?: (productId: string) => void;
}

export const ProductPhotoUpload: React.FC<ProductPhotoUploadProps> = ({
  product,
  onPhotoUploaded,
}) => {
  const {
    currentUser,
    updateProduct,
    cloudinaryConfig,
  } = useApp();

  const [uploading, setUploading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReasonInput, setRejectReasonInput] = useState('');

  const isRep = currentUser?.role === 'sales_rep';
  const canApprove = ['branch_manager', 'supervisor', 'sales_department_manager', 'top_management', 'admin', 'developer'].includes(currentUser?.role || '');

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) return;
    if (!selectedFile.type.startsWith('image/')) {
      setErrorMsg('يرجى اختيار ملف صورة فقط');
      return;
    }
    setErrorMsg(null);
    setFile(selectedFile);
    setPreviewUrl(URL.createObjectURL(selectedFile));
  };

  const handleUpload = async () => {
    if (!file || !currentUser) return;
    setUploading(true);
    setErrorMsg(null);
    try {
      const effectiveConfig = normalizeCloudinaryConfig(cloudinaryConfig);
      if (!effectiveConfig.cloudName || !effectiveConfig.uploadPreset) {
        setErrorMsg('إعدادات Cloudinary غير مكتملة — يرجى ضبط السحابة من الإعدادات');
        setUploading(false);
        return;
      }

      const uploaded = await uploadProductPhoto(file, effectiveConfig, product.code, product.id);
      if (!uploaded.url || /^blob:/i.test(uploaded.url)) {
        setErrorMsg('تعذر رفع الصورة إلى السحابة، تأكد من اتصال الإنترنت ثم أعد المحاولة');
        setUploading(false);
        return;
      }

      const updatedProduct: Product = {
        ...product,
        imageUrl: uploaded.url,
        cloudinaryPublicId: uploaded.publicId ?? product.cloudinaryPublicId,
        photoStatus: 'pending',
        photoUploadedBy: currentUser.name,
        photoUploadedAt: new Date().toISOString(),
        photoApprovedBy: undefined,
        photoApprovedAt: undefined,
        photoApprovedRole: undefined,
        photoRejectionReason: undefined,
      };

      updateProduct(updatedProduct);
      setUploading(false);
      setFile(null);
      setPreviewUrl(null);
      onPhotoUploaded?.(product.id);
    } catch (err) {
      console.error('Upload error:', err);
      setErrorMsg('فشل رفع الصورة — تأكد من الاتصال بالإنترنت وحاول مرة أخرى');
      setUploading(false);
    }
  };

  const handleApprove = (approve: boolean, reason?: string) => {
    if (!currentUser) return;
    const updatedProduct: Product = {
      ...product,
      photoStatus: approve ? 'approved' : 'rejected',
      photoApprovedBy: currentUser.name,
      photoApprovedAt: new Date().toISOString(),
      photoApprovedRole: currentUser.role,
      photoRejectionReason: approve ? undefined : reason,
    };
    updateProduct(updatedProduct);
    setShowRejectBox(false);
    setRejectReasonInput('');
  };

  const statusColor = (status: string) => {
    switch (status) {
      case 'approved': return 'text-[var(--app-ok-text)] bg-[var(--app-ok-tint)]';
      case 'rejected': return 'text-[var(--app-risk-text)] bg-[var(--app-risk-tint)]';
      default: return 'text-[var(--app-warn-text)] bg-[var(--app-warn-tint)]';
    }
  };

  return (
    <div className="bg-[var(--app-card)] rounded-2xl border border-[var(--app-border)] shadow-sm p-6 space-y-6">
      <div className="flex items-center gap-3">
        <ImageIcon className="w-6 h-6 text-[var(--app-warn-text)]" />
        <h3 className="font-black text-[var(--app-text)]">صورة المنتج - {product.name}</h3>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-[var(--app-risk-line)] bg-[var(--app-risk-tint)] px-3 py-2 text-xs font-bold text-[var(--app-risk-text)] flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="cursor-pointer opacity-80 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex items-center gap-4">
        <div className="w-32 h-32 rounded-xl border border-[var(--app-border)] overflow-hidden flex items-center justify-center bg-[var(--app-card-secondary)]">
          {(previewUrl || product.imageUrl) && (
            <img src={previewUrl || product.imageUrl} alt={product.name} className="w-full h-full object-cover" />
          )}
          {!previewUrl && !product.imageUrl && (
            <div className="flex flex-col items-center justify-center h-full">
              <Upload className="w-8 h-8 text-[var(--app-text-muted)] mb-1" />
              <span className="text-[10px] text-[var(--app-text-muted)]">لا توجد صورة</span>
            </div>
          )}
        </div>

        <div className="flex-1">
          {product.photoStatus && (
            <div className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold ${statusColor(product.photoStatus)}`}>
              {product.photoStatus === 'approved' ? '✓ معتمدة' : product.photoStatus === 'rejected' ? '✗ مرفوضة' : '⏳ قيد الانتظار'}
              {product.photoApprovedBy && <span className="text-[9px] opacity-70">بواسطة: {product.photoApprovedBy}</span>}
            </div>
          )}
          {product.photoRejectionReason && (
            <div className="mt-1 text-[10px] text-[var(--app-risk-text)]">السبب: {product.photoRejectionReason}</div>
          )}
        </div>
      </div>

      {isRep && (
        <div className="space-y-3">
          <label className="block text-xs font-bold text-[var(--app-text-muted)]">رفع صورة المنتج</label>
          <div className="relative">
            <input
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
            />
            <button
              type="button"
              disabled={uploading}
              className="w-full py-3 rounded-xl border-2 border-dashed border-[var(--app-border)] text-sm font-bold text-[var(--app-text-muted)] hover:border-[var(--app-warn)] hover:bg-[var(--app-warn-tint)] transition flex items-center justify-center gap-2"
            >
              <Upload className="w-4 h-4" />
              {file ? 'تغيير الصورة' : 'اختر صورة من الجهاز'}
            </button>
          </div>
          {previewUrl && (
            <button
              type="button"
              onClick={handleUpload}
              disabled={uploading}
              className="w-full py-2 rounded-xl bg-slate-900 dark:bg-blue-600 text-white font-bold text-sm hover:bg-slate-800 dark:hover:bg-blue-700 transition disabled:opacity-50"
            >
              {uploading ? 'جاري الرفع...' : 'رفع الصورة (ستكون قيد الانتظار للموافقة)'}
            </button>
          )}
        </div>
      )}

      {/* اعتماد الصورة للمدراء - Pending */}
      {canApprove && product.photoStatus === 'pending' && (
        <div className="bg-[var(--app-warn-tint)] rounded-xl p-4 border border-[var(--app-warn-line)] space-y-2.5">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[var(--app-warn-text)]" />
            <span className="font-black text-[var(--app-warn-text)] text-sm">في انتظار اعتماد الصورة</span>
          </div>
          {showRejectBox ? (
            <div className="space-y-2">
              <input
                type="text"
                value={rejectReasonInput}
                onChange={(e) => setRejectReasonInput(e.target.value)}
                placeholder="اكتب سبب رفض الصورة..."
                className="w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] text-[var(--app-text)] px-3 py-2 text-xs font-bold"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleApprove(false, rejectReasonInput.trim() || 'غير مطابقة للمواصفات')}
                  className="flex-1 py-2 rounded-xl bg-[var(--app-risk)] text-white font-bold text-xs cursor-pointer"
                >
                  تأكيد الرفض
                </button>
                <button
                  type="button"
                  onClick={() => { setShowRejectBox(false); setRejectReasonInput(''); }}
                  className="px-4 py-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] text-[var(--app-text)] font-bold text-xs cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleApprove(true)}
                className="flex-1 py-2 rounded-xl bg-[var(--app-ok)] text-white font-bold text-sm inline-flex items-center justify-center gap-1 transition cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                اعتماد
              </button>
              <button
                type="button"
                onClick={() => setShowRejectBox(true)}
                className="flex-1 py-2 rounded-xl bg-[var(--app-risk)] text-white font-bold text-sm inline-flex items-center justify-center gap-1 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
                رفض
              </button>
            </div>
          )}
        </div>
      )}

      {canApprove && product.photoStatus === 'rejected' && (
        <div className="bg-[var(--app-risk-tint)] rounded-xl p-4 border border-[var(--app-risk-line)]">
          <div className="flex items-center gap-2 mb-2">
            <X className="w-4 h-4 text-[var(--app-risk-text)]" />
            <span className="font-black text-[var(--app-risk-text)] text-sm">الصورة مرفوضة</span>
          </div>
          <div className="text-[10px] text-[var(--app-risk-text)]">{product.photoRejectionReason}</div>
          <button
            type="button"
            onClick={() => handleApprove(true)}
            className="mt-2 py-2 rounded-xl bg-[var(--app-ok)] text-white font-bold text-sm hover:opacity-90 transition w-full cursor-pointer"
          >
            اعتماد الصورة الآن
          </button>
        </div>
      )}
    </div>
  );
};