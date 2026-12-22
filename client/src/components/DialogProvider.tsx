import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';

type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

export interface PromptOptions {
  title?: string;
  message: string;
  placeholder?: string;
  maxLength?: number;
  confirmLabel?: string;
  cancelLabel?: string;
}

interface PendingConfirm {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

interface PendingPrompt {
  options: PromptOptions;
  resolve: (value: string | null) => void;
}

export interface DialogContextValue {
  toast: {
    success: (message: string) => void;
    error: (message: string) => void;
    info: (message: string) => void;
  };
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
  prompt: (options: PromptOptions | string) => Promise<string | null>;
}

const DialogContext = createContext<DialogContextValue | null>(null);

// Imperative bridge so callbacks outside React render trees can trigger
// themed toasts/dialogs instead of blocking native window.alert/confirm/prompt.
let activeApi: DialogContextValue | null = null;

export const appToast = {
  success: (message: string) => activeApi?.toast.success(message),
  error: (message: string) => activeApi?.toast.error(message),
  info: (message: string) => activeApi?.toast.info(message),
};

export function appConfirm(options: ConfirmOptions | string): Promise<boolean> {
  if (activeApi) return activeApi.confirm(options);
  const msg = typeof options === 'string' ? options : options.message;
  return Promise.resolve(typeof window !== 'undefined' ? window.confirm(msg) : false);
}

export function appPrompt(options: PromptOptions | string): Promise<string | null> {
  if (activeApi) return activeApi.prompt(options);
  const msg = typeof options === 'string' ? options : options.message;
  return Promise.resolve(typeof window !== 'undefined' ? window.prompt(msg) : null);
}

export const useDialogs = (): DialogContextValue => {
  const ctx = useContext(DialogContext);
  if (!ctx) {
    throw new Error('useDialogs must be used inside <DialogProvider>');
  }
  return ctx;
};

export const DialogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<PendingPrompt | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const nextToastId = useRef(1);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ToastKind, message: string) => {
      const id = nextToastId.current++;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
      window.setTimeout(() => dismissToast(id), kind === 'error' ? 5000 : 3500);
    },
    [dismissToast]
  );

  const confirm = useCallback((options: ConfirmOptions | string) => {
    const normalized: ConfirmOptions = typeof options === 'string' ? { message: options } : options;
    return new Promise<boolean>((resolve) => {
      setPendingConfirm({ options: normalized, resolve });
    });
  }, []);

  const prompt = useCallback((options: PromptOptions | string) => {
    const normalized: PromptOptions = typeof options === 'string' ? { message: options } : options;
    setPromptValue('');
    return new Promise<string | null>((resolve) => {
      setPendingPrompt({ options: normalized, resolve });
    });
  }, []);

  const api: DialogContextValue = {
    toast: {
      success: (m) => pushToast('success', m),
      error: (m) => pushToast('error', m),
      info: (m) => pushToast('info', m),
    },
    confirm,
    prompt,
  };

  useEffect(() => {
    activeApi = api;
    return () => {
      if (activeApi === api) activeApi = null;
    };
  });

  useEffect(() => {
    if (!pendingConfirm && !pendingPrompt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingConfirm) {
          pendingConfirm.resolve(false);
          setPendingConfirm(null);
        } else if (pendingPrompt) {
          pendingPrompt.resolve(null);
          setPendingPrompt(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirm, pendingPrompt]);

  const closeConfirm = (result: boolean) => {
    if (!pendingConfirm) return;
    pendingConfirm.resolve(result);
    setPendingConfirm(null);
  };

  const closePrompt = (result: string | null) => {
    if (!pendingPrompt) return;
    pendingPrompt.resolve(result);
    setPendingPrompt(null);
    setPromptValue('');
  };

  return (
    <DialogContext.Provider value={api}>
      {children}

      {/* Toast Container */}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="fixed bottom-4 right-4 z-[200] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl border shadow-xl backdrop-blur-md text-xs text-theme-primary ${
              t.kind === 'error'
                ? 'bg-red-950/90 border-red-500/40 text-red-100'
                : t.kind === 'success'
                ? 'bg-emerald-950/90 border-emerald-500/40 text-emerald-100'
                : 'bg-theme-secondary/95 border-theme'
            }`}
          >
            {t.kind === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
            ) : t.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
            ) : (
              <Info className="w-4 h-4 text-theme-accent flex-shrink-0 mt-0.5" />
            )}
            <span className="flex-1 leading-snug">{t.message}</span>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="Dismiss notification"
              className="text-theme-secondary hover:text-theme-primary p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>

      {/* Confirm Modal */}
      {pendingConfirm && (
        <div
          className="fixed inset-0 z-[210] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="twine-confirm-title"
          aria-describedby="twine-confirm-desc"
        >
          <div className="w-full max-w-sm bg-theme-secondary border border-theme rounded-2xl shadow-2xl p-5 space-y-4">
            <h3 id="twine-confirm-title" className="text-sm font-bold text-theme-primary">
              {pendingConfirm.options.title || 'Confirm action'}
            </h3>
            <p id="twine-confirm-desc" className="text-xs text-theme-secondary leading-relaxed">
              {pendingConfirm.options.message}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="confirm-dialog-cancel"
                onClick={() => closeConfirm(false)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-theme-input hover:bg-theme-hover text-theme-primary transition-colors"
              >
                {pendingConfirm.options.cancelLabel || 'Cancel'}
              </button>
              <button
                type="button"
                data-testid="confirm-dialog-accept"
                onClick={() => closeConfirm(true)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold text-white transition-opacity hover:opacity-90 ${
                  pendingConfirm.options.destructive ? 'bg-red-600' : 'bg-theme-active'
                }`}
              >
                {pendingConfirm.options.confirmLabel || 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Prompt Modal */}
      {pendingPrompt && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            closePrompt(promptValue);
          }}
          className="fixed inset-0 z-[210] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="twine-prompt-title"
        >
          <div className="w-full max-w-sm bg-theme-secondary border border-theme rounded-2xl shadow-2xl p-5 space-y-4">
            <h3 id="twine-prompt-title" className="text-sm font-bold text-theme-primary">
              {pendingPrompt.options.title || 'Enter value'}
            </h3>
            <p className="text-xs text-theme-secondary leading-relaxed">
              {pendingPrompt.options.message}
            </p>
            <input
              type="text"
              autoFocus
              value={promptValue}
              onChange={(e) => setPromptValue(e.target.value)}
              placeholder={pendingPrompt.options.placeholder}
              maxLength={pendingPrompt.options.maxLength}
              className="w-full px-3 py-2 rounded-xl bg-theme-input border border-theme text-sm text-theme-primary focus:outline-none"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="prompt-dialog-cancel"
                onClick={() => closePrompt(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-theme-input hover:bg-theme-hover text-theme-primary transition-colors"
              >
                {pendingPrompt.options.cancelLabel || 'Cancel'}
              </button>
              <button
                type="submit"
                data-testid="prompt-dialog-accept"
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-theme-active hover:opacity-90 transition-opacity"
              >
                {pendingPrompt.options.confirmLabel || 'Submit'}
              </button>
            </div>
          </div>
        </form>
      )}
    </DialogContext.Provider>
  );
};
