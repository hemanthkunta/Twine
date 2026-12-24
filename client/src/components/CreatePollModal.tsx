import React, { useState } from 'react';
import { BarChart3, Plus, Trash2, X, Check, HelpCircle, EyeOff } from 'lucide-react';
import { ApiService } from '../services/api';
import { Message } from '../types/index';

interface CreatePollModalProps {
  chatId: string;
  onClose: () => void;
  onPollCreated: (message: Message) => void;
}

export const CreatePollModal: React.FC<CreatePollModalProps> = ({ chatId, onClose, onPollCreated }) => {
  const [question, setQuestion] = useState('');
  const [tasks, setTasks] = useState(false);
  const [options, setOptions] = useState<string[]>(['', '']);
  const [isAnonymous, setIsAnonymous] = useState(true);
  const [isQuiz, setIsQuiz] = useState(false);
  const [correctOptionIdx, setCorrectOptionIdx] = useState<number>(0);
  const [explanation, setExplanation] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleAddOption = () => {
    if (options.length < 8) {
      setOptions([...options, '']);
    }
  };

  const handleOptionChange = (index: number, val: string) => {
    const updated = [...options];
    updated[index] = val;
    setOptions(updated);
  };

  const handleRemoveOption = (index: number) => {
    if (options.length > 2) {
      setOptions(options.filter((_, i) => i !== index));
      setCorrectOptionIdx((currentIndex) => {
        if (currentIndex === index) return -1;
        return currentIndex > index ? currentIndex - 1 : currentIndex;
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // The server receives the *filtered* options, so the correct option has
    // to be named by its position in that list. The index the UI holds is a
    // position in the unfiltered list, and the two are not the same once an
    // option in the middle was emptied: with ['A', '', 'C'] the answer 'C'
    // sits at index 2 of the editor and index 1 of the payload. Sending the
    // editor's index marked the wrong option — or none at all.
    const validOptions: string[] = [];
    const editorIndexOf: number[] = [];
    options.forEach((option, editorIndex) => {
      const trimmed = option.trim();
      if (trimmed) {
        validOptions.push(trimmed);
        editorIndexOf.push(editorIndex);
      }
    });
    if (!question.trim() || validOptions.length < 2) {
      setError(tasks ? 'Enter a list title and at least two tasks.' : 'Enter a question and at least two options.');
      return;
    }

    const payloadIndex = isQuiz ? editorIndexOf.indexOf(correctOptionIdx) : -1;
    if (isQuiz && payloadIndex < 0) {
      // The marked answer was an empty option — there is nothing to mark.
      setError('Choose a non-empty option as the correct answer.');
      return;
    }

    setError('');
    setLoading(true);
    try {
      const res = await ApiService.createPoll({
        chatId,
        question: (tasks ? '[Task signup] ' : '') + question.trim(),
        options: validOptions,
        isAnonymous: tasks ? false : isAnonymous,
        isQuiz,
        correctOptionIndex: isQuiz ? payloadIndex : undefined,
        explanation: isQuiz ? explanation.trim() : undefined,
      });

      onPollCreated(res.message);
      onClose();
    } catch {
      setError('Could not publish. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="w-full max-w-lg glass-modal rounded-3xl max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain shadow-2xl border border-[rgba(255,255,255,0.12)] pointer-events-auto">
        {/* Header */}
        <div className="p-4 px-6 bg-[#17212b] border-b border-[rgba(255,255,255,0.06)] flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 rounded-xl bg-[#2f88ff]/15 border border-[#2f88ff]/30 text-[#3fc5f0]">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">New Poll or Quiz</h3>
              <p className="text-[11px] text-[#7f91a4]">Interactive community voting</p>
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
        <form onChange={() => setError('')} onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4">
          <label className="flex items-center gap-2 text-sm text-white">
            <input type="checkbox" checked={tasks} disabled={loading} onChange={e=>{
              setTasks(e.target.checked);
              if(e.target.checked) setIsQuiz(false);
            }}/>Task sign-up
          </label>
          {tasks && <p className="text-xs text-sky-200">Enter at least two tasks. Each member can volunteer for one task at a time. Multiple volunteers can help. Sign-ups are visible and stored as a poll without end-to-end encryption.</p>}
          {/* Question */}
          <div>
            <label className="block text-xs font-bold text-[#7f91a4] uppercase tracking-wider mb-1.5">
              {tasks ? 'List title' : 'Question'}
            </label>
            <input
              type="text"
              required
              aria-label={tasks ? 'List title' : 'Question'}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={tasks ? 'Plan a team lunch' : 'Ask a question...'}
              className="w-full px-3.5 py-2.5 bg-[#0f1822] border border-[rgba(255,255,255,0.08)] rounded-xl text-white text-xs focus:border-[#2f88ff]"
            />
          </div>

          {/* Options */}
          <div>
            <label className="block text-xs font-bold text-[#7f91a4] uppercase tracking-wider mb-1.5">
              {tasks ? 'Tasks' : 'Poll Options'}
            </label>
            <div className="space-y-2">
              {options.map((opt, idx) => (
                <div key={idx} className="flex items-center space-x-2">
                  {isQuiz && (
                    <button
                      type="button"
                      aria-pressed={correctOptionIdx === idx}
                      aria-label={`Mark option ${idx + 1} correct`}
                      onClick={() => { setCorrectOptionIdx(idx); setError(''); }}
                      className={`shrink-0 w-8 h-8 rounded-full flex items-center justify-center border transition-all ${
                        correctOptionIdx === idx
                          ? 'bg-emerald-500 border-emerald-400 text-white'
                          : 'border-white/20 text-transparent hover:border-emerald-500'
                      }`}
                      title="Set as correct answer"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  )}

                  <input
                    type="text"
                    required
                    value={opt}
                    onChange={(e) => handleOptionChange(idx, e.target.value)}
                    aria-label={`${tasks ? 'Task' : 'Option'} ${idx + 1}`}
                    placeholder={`${tasks ? 'Task' : 'Option'} ${idx + 1}`}
                    className="flex-1 min-w-0 px-3 py-2 bg-[#0f1822] border border-[rgba(255,255,255,0.08)] rounded-xl text-white text-xs focus:border-[#2f88ff]"
                  />

                  {options.length > 2 && (
                    <button
                      type="button"
                      aria-label={`Remove ${tasks ? 'task' : 'option'} ${idx+1}`}
                      onClick={() => { handleRemoveOption(idx); setError(''); }}
                      className="p-2 text-[#7f91a4] hover:text-red-400"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {options.length < 8 && (
              <button
                type="button"
                onClick={handleAddOption}
                className="mt-2 text-xs font-semibold text-[#3fc5f0] hover:underline flex items-center space-x-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{tasks ? 'Add a task' : 'Add an Option'}</span>
              </button>
            )}
          </div>

          {/* Settings / Toggles */}
          <div hidden={tasks} className="space-y-2 pt-2 border-t border-[rgba(255,255,255,0.06)]">
            <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] flex items-center justify-between">
              <div>
                <div className="text-xs font-semibold text-white">Anonymous Voting</div>
                <div className="text-[10px] text-[#7f91a4]">Hide voter identities from results</div>
              </div>
              <input
                type="checkbox"
                aria-label="Anonymous Voting" checked={isAnonymous}
                onChange={(e) => setIsAnonymous(e.target.checked)}
                className="w-4 h-4 accent-[#2f88ff]"
              />
            </div>

            <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] flex items-center justify-between">
              <div>
                <div className="text-xs font-semibold text-white">Quiz Mode</div>
                <div className="text-[10px] text-[#7f91a4]">Has one correct answer with explanation</div>
              </div>
              <input
                type="checkbox"
                aria-label="Quiz Mode" checked={isQuiz}
                onChange={(e) => setIsQuiz(e.target.checked)}
                className="w-4 h-4 accent-[#2f88ff]"
              />
            </div>

            {isQuiz && (
              <div className="p-3 rounded-2xl bg-[#0f1822] border border-[rgba(255,255,255,0.06)] space-y-1">
                <label className="text-[11px] font-semibold text-[#7f91a4]">Explanation (Shown after voting)</label>
                <input
                  type="text"
                  aria-label="Explanation" value={explanation}
                  onChange={(e) => setExplanation(e.target.value)}
                  placeholder="Explain why this answer is correct..."
                  className="w-full px-3 py-1.5 bg-[#17212b] border border-[rgba(255,255,255,0.08)] rounded-xl text-white text-xs"
                />
              </div>
            )}
          </div>

          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 bg-gradient-to-r from-[#2f88ff] to-[#3fc5f0] hover:opacity-95 text-white font-bold text-xs rounded-xl shadow-lg shadow-[#2f88ff]/25 transition-all"
          >
            {loading ? 'Publishing...' : tasks ? 'Create task list' : 'Create Poll'}
          </button>
        </form>
      </div>
    </div>
  );
};
