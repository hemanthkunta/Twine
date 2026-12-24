import React from 'react';
import { Sparkles, X, Phone, Clock, Info } from 'lucide-react';

interface CallSummaryModalProps {
  summaryData: {
    title: string;
    summary: string;
    keyDecisions: string[];
    actionItems: string[];
    durationFormatted: string;
  };
  onClose: () => void;
}

/**
 * The post-call summary.
 *
 * Twine does not record or transcribe calls, so the server can only state
 * the call metadata. The decision and action lists are shown when the server
 * sends them and are omitted when it sends none — a missing list is not
 * padded with invented content.
 */
export const CallSummaryModal: React.FC<CallSummaryModalProps> = ({ summaryData, onClose }) => {
  const hasDecisions = summaryData.keyDecisions?.length > 0;
  const hasActions = summaryData.actionItems?.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="w-full max-w-lg glass-modal rounded-3xl max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain shadow-2xl border border-[rgba(255,255,255,0.12)]">
        {/* Header */}
        <div className="p-4 px-6 bg-[#17212b] border-b border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-[#3fc5f0]/15 border border-[#3fc5f0]/30 text-[#3fc5f0]">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">{summaryData.title}</h3>
              <p className="text-[11px] text-[#7f91a4]">Call Summary</p>
            </div>
          </div>

          <button type="button" aria-label="Close"
            onClick={onClose}
            className="min-w-9 min-h-9 grid place-items-center shrink-0 rounded-lg text-[#7f91a4] hover:text-white hover:bg-[#242f3d]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          <div className="p-3.5 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] text-xs text-white/90 leading-relaxed">
            {summaryData.summary}
          </div>

          <div className="flex items-center space-x-2 text-xs text-[#7f91a4]">
            <Clock className="w-4 h-4" />
            <span>Duration: {summaryData.durationFormatted}</span>
          </div>

          {hasDecisions && (
            <div>
              <h4 className="text-xs font-bold text-[#3fc5f0] uppercase tracking-wider mb-2">
                Key Decisions Made
              </h4>
              <ul className="space-y-1.5">
                {summaryData.keyDecisions.map((kd, idx) => (
                  <li key={idx} className="flex items-start space-x-2 text-xs text-white/80">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#3fc5f0] mt-1.5 flex-shrink-0" />
                    <span>{kd}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {hasActions && (
            <div>
              <h4 className="text-xs font-bold text-amber-400 uppercase tracking-wider mb-2">
                Action Items
              </h4>
              <ul className="space-y-1.5">
                {summaryData.actionItems.map((ai, idx) => (
                  <li key={idx} className="flex items-start space-x-2 text-xs text-white/80">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mt-1.5 flex-shrink-0" />
                    <span>{ai}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!hasDecisions && !hasActions && (
            <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] text-[11px] text-[#7f91a4] flex items-start space-x-2">
              <Info className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>
                No transcript was captured, so there are no decisions or action items to report.
              </span>
            </div>
          )}

          <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] text-[11px] text-[#7f91a4] flex items-start space-x-2">
            <Phone className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>
              Calls are peer-to-peer and are not stored on the server, so this summary is
              rebuilt from the call metadata alone.
            </span>
          </div>

          <button
            onClick={onClose}
            className="w-full py-2.5 bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] hover:opacity-95 font-semibold text-white text-xs rounded-xl shadow-lg transition-all"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
