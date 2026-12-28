'use client';

import { useEffect, useState } from 'react';
import { CalendarClock, CheckCircle2, Mail, Plus, Send, Trash2, AlertTriangle } from 'lucide-react';
import { useToast } from '@/context/ToastContext';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface EmailEscalationSettingsPanelProps {
  companyName?: string;
}

export function EmailEscalationSettingsPanel({ companyName }: EmailEscalationSettingsPanelProps) {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendingEscalation, setSendingEscalation] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [toList, setToList] = useState<string[]>([]);
  const [ccList, setCcList] = useState<string[]>([]);
  const [toInput, setToInput] = useState('');
  const [ccInput, setCcInput] = useState('');
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [updatedBy, setUpdatedBy] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/settings/email-escalation')
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (data.success) {
          setEnabled(Boolean(data.enabled));
          setToList(Array.isArray(data.to) ? data.to : []);
          setCcList(Array.isArray(data.cc) ? data.cc : []);
          setUpdatedAt(data.updatedAt || null);
          setUpdatedBy(data.updatedBy || null);
        }
      })
      .catch(() => {
        if (active) showToast('Could not load weekly report settings', 'error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [showToast]);

  const addEmail = (kind: 'to' | 'cc') => {
    const raw = (kind === 'to' ? toInput : ccInput).trim().toLowerCase();
    if (!raw) return;
    if (!EMAIL_PATTERN.test(raw)) {
      setStatusMessage({ type: 'error', text: `"${raw}" is not a valid email address.` });
      return;
    }
    setStatusMessage(null);
    if (kind === 'to') {
      if (!toList.includes(raw)) setToList((prev) => [...prev, raw]);
      setToInput('');
    } else {
      if (!ccList.includes(raw)) setCcList((prev) => [...prev, raw]);
      setCcInput('');
    }
  };

  const removeEmail = (kind: 'to' | 'cc', email: string) => {
    if (kind === 'to') setToList((prev) => prev.filter((item) => item !== email));
    else setCcList((prev) => prev.filter((item) => item !== email));
  };

  const handleSave = async () => {
    setSaving(true);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/settings/email-escalation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, to: toList, cc: ccList }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save email settings.');
      }
      setUpdatedAt(data.updatedAt || null);
      setUpdatedBy(data.updatedBy || null);
      setStatusMessage({ type: 'success', text: 'Weekly report settings saved.' });
      showToast('Weekly report settings saved', 'success');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to save email settings.';
      setStatusMessage({ type: 'error', text: msg });
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSendNow = async () => {
    if (toList.length === 0) {
      setStatusMessage({ type: 'error', text: 'Add at least one "To" email address before sending.' });
      return;
    }
    setSending(true);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/reports/weekly-escalation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: toList, cc: ccList.length ? ccList : undefined }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to send weekly escalation email.');
      }
      setStatusMessage({
        type: 'success',
        text: `Weekly report sent (${data.attachment}).`,
      });
      showToast('Weekly report sent', 'success');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to send email.';
      setStatusMessage({ type: 'error', text: msg });
      showToast(msg, 'error');
    } finally {
      setSending(false);
    }
  };

  const handleSendEscalationNow = async () => {
    if (toList.length === 0) {
      setStatusMessage({ type: 'error', text: 'Add at least one "To" email address before sending.' });
      return;
    }
    setSendingEscalation(true);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/reports/escalation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: toList, cc: ccList.length ? ccList : undefined, force: false }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to send escalation report.');
      }
      const msg = data.skipped
        ? 'No delayed/pending breakdowns or overdue PPMs right now — escalation mail skipped.'
        : `Escalation report sent (${data.attachment}).`;
      setStatusMessage({ type: 'success', text: msg });
      showToast(msg, 'success');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to send escalation report.';
      setStatusMessage({ type: 'error', text: msg });
      showToast(msg, 'error');
    } finally {
      setSendingEscalation(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
        Loading weekly report settings...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200/90 bg-white p-5 sm:p-6 shadow-xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-start gap-3">
            <span className="p-2.5 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-100">
              <Mail className="w-5 h-5" />
            </span>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                Weekly Reports {companyName ? `— ${companyName}` : ''}
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                Configure who receives the automatic weekly summary table and Breakdown Status History PDF.
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span className="text-xs sm:text-sm font-semibold text-slate-700">
              Auto-send every Monday
            </span>
          </label>
        </div>

        <div className="flex items-center gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-700">
          <CalendarClock className="w-4 h-4 text-indigo-600 shrink-0" />
          <span>
            <strong>Schedule:</strong> Every Monday at <strong>08:30 AM IST</strong> (`0 3 * * 1` UTC)
          </span>
        </div>

        {/* TO Recipients */}
        <div className="space-y-2.5">
          <label className="block text-sm font-semibold text-slate-800">
            To — Primary Recipients
          </label>
          <div className="flex gap-2">
            <input
              type="email"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addEmail('to');
                }
              }}
              placeholder="manager@company.com"
              className="flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
            <button
              type="button"
              onClick={() => addEmail('to')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Add
            </button>
          </div>
          {toList.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {toList.map((email) => (
                <span
                  key={email}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700"
                >
                  {email}
                  <button
                    type="button"
                    onClick={() => removeEmail('to', email)}
                    aria-label={`Remove ${email}`}
                    className="text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-400 italic">No primary recipients added yet.</p>
          )}
        </div>

        {/* CC Recipients */}
        <div className="space-y-2.5">
          <label className="block text-sm font-semibold text-slate-800">
            CC Recipients (Optional)
          </label>
          <div className="flex gap-2">
            <input
              type="email"
              value={ccInput}
              onChange={(e) => setCcInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addEmail('cc');
                }
              }}
              placeholder="supervisor@company.com"
              className="flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
            <button
              type="button"
              onClick={() => addEmail('cc')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Add
            </button>
          </div>
          {ccList.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {ccList.map((email) => (
                <span
                  key={email}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700"
                >
                  {email}
                  <button
                    type="button"
                    onClick={() => removeEmail('cc', email)}
                    aria-label={`Remove ${email}`}
                    className="text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-400 italic">No CC recipients added.</p>
          )}
        </div>

        {statusMessage && (
          <div
            role="status"
            className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
              statusMessage.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {statusMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{statusMessage.text}</span>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <div className="text-[11px] text-slate-500">
            {updatedAt
              ? `Last updated ${new Date(updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}${updatedBy ? ` by ${updatedBy}` : ''}`
              : 'Not saved yet.'}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSendEscalationNow}
              disabled={sendingEscalation || sending || saving || toList.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              {sendingEscalation ? 'Checking...' : 'Send Escalation Report'}
            </button>
            <button
              type="button"
              onClick={handleSendNow}
              disabled={sending || sendingEscalation || saving || toList.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              {sending ? 'Sending...' : 'Send Weekly Report'}
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || sending || sendingEscalation}
              className="settings-primary disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save Weekly Report Settings'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
