import React, { useState, useEffect, useCallback } from 'react';
import ReminderSettings from './ReminderSettings';
import api, { API_ORIGIN } from '../services/api';
import {
  Loader2, Plug, CheckCircle2, AlertCircle, RefreshCw, Save, Link2, MessageCircle,
  ShieldCheck, Info, Sheet, Video,
} from 'lucide-react';

// Admin panel: Meta Lead Ads + WhatsApp integration. Self-contained (fetches its
// own settings status + jobs). Tokens are write-only — the server returns only a
// masked hint + a "configured" boolean, never the raw value.
const IntegrationsPanel = () => {
  const [loading, setLoading] = useState(true);
  const [cfg, setCfg] = useState(null); // masked settings view
  const [jobs, setJobs] = useState([]);
  const [forms, setForms] = useState(null); // null = not loaded yet
  const [busy, setBusy] = useState('');     // which action is in flight
  const [msg, setMsg] = useState({ type: '', text: '' });

  // Editable inputs (tokens are write-only; blank = leave unchanged)
  const [metaToken, setMetaToken] = useState('');
  const [metaPageId, setMetaPageId] = useState('');
  const [metaGraphVersion, setMetaGraphVersion] = useState('v21.0');
  const [waToken, setWaToken] = useState('');
  const [waPhoneId, setWaPhoneId] = useState('');
  const [waTemplate, setWaTemplate] = useState('');
  const [waVerify, setWaVerify] = useState('');
  const [waAppSecret, setWaAppSecret] = useState('');
  const [waPin, setWaPin] = useState('');

  const [waInterviewTemplate, setWaInterviewTemplate] = useState('');
  const [waThanksTemplate, setWaThanksTemplate] = useState('');
  const [transcriptionKey, setTranscriptionKey] = useState('');
  const [serviceAccount, setServiceAccount] = useState('');
  const [sheetJob, setSheetJob] = useState('');
  const [sheetUrl, setSheetUrl] = useState('');

  const flash = (type, text) => { setMsg({ type, text }); setTimeout(() => setMsg({ type: '', text: '' }), 6000); };

  const load = useCallback(async () => {
    try {
      const [s, j] = await Promise.all([api.get('/settings'), api.get('/jobs')]);
      if (s.data.success) {
        const d = s.data.data;
        setCfg(d);
        setMetaPageId(d.metaPageId || '');
        setMetaGraphVersion(d.metaGraphVersion || 'v21.0');
        setWaPhoneId(d.whatsappPhoneNumberId || '');
        setWaTemplate(d.whatsappTemplateName || '');
        setWaInterviewTemplate(d.whatsappInterviewTemplateName || '');
        setWaThanksTemplate(d.whatsappThanksTemplateName || '');
      }
      if (j.data.success) setJobs(j.data.data || []);
    } catch {
      flash('error', 'Could not load integration settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const saveMeta = async () => {
    setBusy('saveMeta');
    try {
      const payload = { metaPageId, metaGraphVersion };
      if (metaToken.trim()) payload.metaAccessToken = metaToken.trim();
      const res = await api.put('/settings', payload);
      if (res.data.success) { setMetaToken(''); flash('success', 'Meta credentials saved.'); await load(); }
    } catch (err) { flash('error', err.response?.data?.message || 'Save failed.'); }
    finally { setBusy(''); }
  };

  const saveWa = async () => {
    setBusy('saveWa');
    try {
      const payload = { whatsappPhoneNumberId: waPhoneId, whatsappTemplateName: waTemplate };
      if (waToken.trim()) payload.whatsappAccessToken = waToken.trim();
      if (waVerify.trim()) payload.whatsappVerifyToken = waVerify.trim();
      if (waAppSecret.trim()) payload.whatsappAppSecret = waAppSecret.trim();
      const res = await api.put('/settings', payload);
      if (res.data.success) { setWaToken(''); setWaAppSecret(''); flash('success', 'WhatsApp settings saved.'); await load(); }
    } catch (err) { flash('error', err.response?.data?.message || 'Save failed.'); }
    finally { setBusy(''); }
  };

  const testMeta = async () => {
    setBusy('test');
    try {
      const res = await api.post('/integrations/meta/test');
      flash(res.data.success ? 'success' : 'error', res.data.message);
    } catch (err) { flash('error', err.response?.data?.message || 'Connection test failed.'); }
    finally { setBusy(''); }
  };

  // One save/request with the shared busy + flash handling; true when it worked.
  const run = async (name, request, done) => {
    setBusy(name);
    try {
      const res = await request();
      flash('success', done || res.data.message);
      await load();
      return true;
    } catch (err) {
      flash('error', err.response?.data?.message || 'That did not work. Please try again.');
      return false;
    } finally { setBusy(''); }
  };

  const activateNumber = async () => {
    if (await run('activateWa', () => api.post('/integrations/whatsapp/activate', { pin: waPin }))) setWaPin('');
  };

  const saveInterview = async () => {
    const payload = { whatsappInterviewTemplateName: waInterviewTemplate, whatsappThanksTemplateName: waThanksTemplate };
    if (transcriptionKey.trim()) payload.transcriptionApiKey = transcriptionKey.trim();
    if (await run('saveInterview', () => api.put('/settings', payload), 'Interview settings saved.')) setTranscriptionKey('');
  };
  const saveServiceAccount = async () => {
    if (await run('saveSheet', () => api.put('/settings', { googleServiceAccount: serviceAccount }), 'Google access saved. Now share your sheet with the email shown.')) setServiceAccount('');
  };
  const linkSheet = async () => {
    if (await run('linkSheet', () => api.post('/integrations/google-sheet/link', { jobId: sheetJob, url: sheetUrl }))) { setSheetUrl(''); setSheetJob(''); }
  };
  const unlinkSheet = (job) => {
    if (window.confirm(`Stop reading the Google Sheet for "${job.title}"? Leads already imported stay.`)) {
      run('linkSheet', () => api.post('/integrations/google-sheet/link', { jobId: job._id, url: '' }));
    }
  };

  const loadForms = async () => {
    setBusy('forms');
    try {
      const res = await api.get('/integrations/meta/forms');
      if (res.data.success) { setForms(res.data.data || []); if (!res.data.data?.length) flash('info', 'No lead forms found on this Page.'); }
    } catch (err) { flash('error', err.response?.data?.message || 'Could not load lead forms.'); }
    finally { setBusy(''); }
  };

  const mapForm = async (jobId, formId) => {
    setBusy(`map:${jobId}`);
    try {
      const res = await api.post('/integrations/meta/map', { jobId, formId: formId || null });
      if (res.data.success) { flash('success', formId ? 'Form linked.' : 'Form unlinked.'); await load(); }
    } catch (err) { flash('error', err.response?.data?.message || 'Mapping failed.'); }
    finally { setBusy(''); }
  };

  const syncNow = async () => {
    setBusy('sync');
    try {
      const res = await api.post('/integrations/meta/sync');
      flash(res.data.success ? 'success' : 'error', res.data.message);
      await load();
    } catch (err) { flash('error', err.response?.data?.message || 'Sync failed.'); }
    finally { setBusy(''); }
  };

  if (loading) return <div className="flex justify-center py-16"><Loader2 size={26} className="animate-spin text-brand-500" /></div>;

  return (
    <div className="space-y-4">
      {/* Prerequisite note */}
      <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-500/5 border border-amber-500/20 text-[11px] text-amber-700 dark:text-amber-300">
        <Info size={14} className="shrink-0 mt-0.5" />
        <span>
          This needs a Meta developer App with the <strong>leads_retrieval</strong> and <strong>whatsapp_business_messaging</strong> permissions
          (App Review + Business Verification), the Page's Lead-Gen ToS accepted, and an approved WhatsApp template with 3 body
          variables: <em>{'{{1}}'} greeting</em> (always “there”), <em>{'{{2}}'} role</em>, <em>{'{{3}}'} upload link</em>. Résumés arrive through the private upload link. Files sent in the chat wait on the <strong>Leads</strong> page for a recruiter to check; to
          receive them, set the App Secret + verify token below and subscribe the webhook to <code>messages</code>. Full steps: <strong>WHATSAPP_SETUP.md</strong>.
          Until then, use Meta's Lead Ads Testing Tool + a WhatsApp test number.
        </span>
      </div>

      {msg.text && (
        <div className={`flex items-center gap-2 p-3 rounded-xl text-[11px] font-medium border ${
          msg.type === 'success' ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20'
            : msg.type === 'error' ? 'bg-rose-500/10 text-rose-600 border-rose-500/20'
              : 'bg-brand-500/10 text-brand-600 border-brand-500/20'}`}>
          {msg.type === 'success' ? <CheckCircle2 size={14} /> : msg.type === 'error' ? <AlertCircle size={14} /> : <Info size={14} />}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Meta connection */}
      <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2"><Plug size={14} className="text-brand-500" /> Meta Lead Ads</h3>
          <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wide ${cfg?.metaConfigured ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20' : 'bg-slate-500/10 text-slate-500'}`}>
            {cfg?.metaConfigured ? 'Connected' : 'Not configured'}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Page access token" hint={cfg?.metaTokenMasked ? `Saved: ${cfg.metaTokenMasked} — leave blank to keep` : 'leads_retrieval Page token'}>
            <input type="password" value={metaToken} onChange={(e) => setMetaToken(e.target.value)} placeholder="EAAG…" className={inputCls} autoComplete="off" />
          </Field>
          <Field label="Page ID">
            <input value={metaPageId} onChange={(e) => setMetaPageId(e.target.value)} placeholder="1234567890" className={inputCls} />
          </Field>
          <Field label="Graph API version">
            <input value={metaGraphVersion} onChange={(e) => setMetaGraphVersion(e.target.value)} placeholder="v21.0" className={inputCls} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <button onClick={saveMeta} disabled={busy === 'saveMeta'} className={btnPrimary}>
            {busy === 'saveMeta' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save
          </button>
          <button onClick={testMeta} disabled={busy === 'test' || !cfg?.metaConfigured} className={btnGhost}>
            {busy === 'test' ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />} Test connection
          </button>
        </div>
      </div>

      {cfg && <ReminderSettings enabled={cfg.remindersEnabled} hours={cfg.reminderHours} onSaved={load} />}

      {/* WhatsApp */}
      <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2"><MessageCircle size={14} className="text-emerald-500" /> WhatsApp resume request</h3>
          <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wide ${cfg?.whatsappConfigured ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20' : 'bg-slate-500/10 text-slate-500'}`}>
            {cfg?.whatsappConfigured ? 'Ready' : 'Not configured'}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="WhatsApp access token" hint={cfg?.whatsappTokenMasked ? `Saved: ${cfg.whatsappTokenMasked} — leave blank to keep` : 'may equal the Meta token'}>
            <input type="password" value={waToken} onChange={(e) => setWaToken(e.target.value)} placeholder="EAAG…" className={inputCls} autoComplete="off" />
          </Field>
          <Field label="Phone number ID">
            <input value={waPhoneId} onChange={(e) => setWaPhoneId(e.target.value)} placeholder="1234567890" className={inputCls} />
          </Field>
          <Field label="Approved template name">
            <input value={waTemplate} onChange={(e) => setWaTemplate(e.target.value)} placeholder="resume_request" className={inputCls} />
          </Field>
          <Field label="Webhook verify token" hint={cfg?.whatsappVerifyTokenMasked ? `Saved: ${cfg.whatsappVerifyTokenMasked} — leave blank to keep` : 'a string you invent; paste the same into Meta'}>
            <input type="password" value={waVerify} onChange={(e) => setWaVerify(e.target.value)} placeholder="my-verify-token" className={inputCls} autoComplete="off" />
          </Field>
          <Field label="App secret" hint={cfg?.whatsappAppSecretMasked ? `Saved: ${cfg.whatsappAppSecretMasked} — leave blank to keep` : 'Meta App → Settings → Basic → App Secret'}>
            <input type="password" value={waAppSecret} onChange={(e) => setWaAppSecret(e.target.value)} placeholder="••••••••" className={inputCls} autoComplete="off" />
          </Field>
        </div>

        {/* Inbound webhook — files people send wait on the Leads page */}
        <div className="mt-3 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/40 border border-slate-200/70 dark:border-darkBorder/70">
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Callback URL — paste into Meta → WhatsApp → Configuration → Webhook (subscribe to <em>messages</em>)</span>
            <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wide shrink-0 ${cfg?.whatsappInboundConfigured ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20' : 'bg-slate-500/10 text-slate-500'}`}>
              {cfg?.whatsappInboundConfigured ? 'Inbound ready' : 'Inbound off'}
            </span>
          </div>
          <code className="block text-[11px] text-slate-700 dark:text-slate-300 break-all select-all">{API_ORIGIN}/api/public/whatsapp/webhook</code>
          <button onClick={() => run('connectWa', () => api.post('/integrations/whatsapp/connect-replies'))} disabled={busy === 'connectWa' || !cfg?.whatsappInboundConfigured || !cfg?.whatsappPhoneNumberId} className={`${btnPrimary} mt-2`}>
            {busy === 'connectWa' ? <Loader2 size={13} className="animate-spin" /> : <MessageCircle size={13} />} Connect replies
          </button>
          <p className="text-[10px] text-slate-500 mt-1">The last step, after Meta accepts the address above. No message is sent to anyone.</p>
        </div>

        <button onClick={saveWa} disabled={busy === 'saveWa'} className={`${btnPrimary} mt-3`}>
          {busy === 'saveWa' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save
        </button>

        {/* One-time step for a number Meta shows as Pending */}
        <div className="mt-4 pt-3 border-t border-slate-200/70 dark:border-darkBorder/70">
          <Field label="Activate number (only if Meta shows it as Pending)" hint="Choose a 6-digit PIN and keep it somewhere safe. It is sent to Meta and not saved here. No message is sent to anyone.">
            <input type="password" inputMode="numeric" maxLength={6} value={waPin} onChange={(e) => setWaPin(e.target.value.replace(/\D/g, ''))} placeholder="6-digit PIN" className={inputCls} autoComplete="new-password" />
          </Field>
          <button onClick={activateNumber} disabled={busy === 'activateWa' || waPin.length !== 6 || !cfg?.whatsappTokenMasked || !cfg?.whatsappPhoneNumberId} className={`${btnPrimary} mt-3`}>
            {busy === 'activateWa' ? <Loader2 size={13} className="animate-spin" /> : <MessageCircle size={13} />} Activate number
          </button>
        </div>
      </div>

      {/* Live Google Sheet of leads */}
      <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark">
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2"><Sheet size={14} className="text-emerald-500" /> Google Sheet leads</h3>
          <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wide ${cfg?.googleServiceAccountEmail ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20' : 'bg-slate-500/10 text-slate-500'}`}>
            {cfg?.googleServiceAccountEmail ? 'Ready' : 'Not configured'}
          </span>
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-3">New rows are imported every couple of minutes and each person gets the WhatsApp résumé request. Rows already in the sheet when you link it are imported without messaging anyone.</p>
        {cfg?.googleServiceAccountEmail && (
          <p className="text-[11px] text-slate-600 dark:text-slate-300 mb-3">Share each sheet as <strong>Viewer</strong> with <code className="select-all break-all">{cfg.googleServiceAccountEmail}</code></p>
        )}
        <Field label="Google service account key (JSON)" hint={cfg?.googleServiceAccountEmail ? 'Saved. Paste a new key only to replace it.' : 'Google Cloud → Service accounts → Keys → Add key → JSON. Paste the whole file. The Google Sheets API must be enabled.'}>
          <textarea rows={2} value={serviceAccount} onChange={(e) => setServiceAccount(e.target.value)} placeholder='{ "type": "service_account", … }' className={`${inputCls} font-mono`} autoComplete="off" spellCheck={false} />
        </Field>
        <button onClick={saveServiceAccount} disabled={busy === 'saveSheet' || !serviceAccount.trim()} className={`${btnPrimary} mt-2`}>
          {busy === 'saveSheet' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save key
        </button>
        {cfg?.googleServiceAccountEmail && (
          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-darkBorder space-y-2">
            {jobs.filter((j) => j.googleSheetId).map((j) => (
              <div key={j._id} className="flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 rounded-xl border border-slate-200/70 dark:border-darkBorder/70 bg-slate-50/50 dark:bg-slate-900/30">
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">{j.title}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{j.googleSheetStatus || 'Waiting for the first sync.'}{j.googleSheetSyncedAt ? ` · ${new Date(j.googleSheetSyncedAt).toLocaleString()}` : ''}</div>
                </div>
                <button onClick={() => unlinkSheet(j)} disabled={busy === 'linkSheet'} className={btnGhost}>Unlink</button>
              </div>
            ))}
            <div className="grid grid-cols-1 md:grid-cols-[220px_1fr_auto] gap-2 md:items-center">
              <select aria-label="Job for the sheet" value={sheetJob} onChange={(e) => setSheetJob(e.target.value)} className={inputCls}>
                <option value="">Choose a job</option>
                {jobs.filter((j) => !j.googleSheetId && j.status === 'Active').map((j) => <option key={j._id} value={j._id}>{j.title}</option>)}
              </select>
              <input aria-label="Google Sheet link" value={sheetUrl} onChange={(e) => setSheetUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" className={inputCls} />
              <button onClick={linkSheet} disabled={busy === 'linkSheet' || !sheetJob || !sheetUrl.trim()} className={btnPrimary}>
                {busy === 'linkSheet' ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />} Link sheet
              </button>
            </div>
          </div>
        )}
      </div>

      {/* AI video interviews */}
      <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2"><Video size={14} className="text-brand-500" /> AI video interviews</h3>
          <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wide ${cfg?.transcriptionReady ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20' : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20'}`}>
            {cfg?.transcriptionReady ? 'Scoring ready' : 'Scoring off'}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="WhatsApp interview template name" hint="An approved template with 3 body variables: {{1}} name, {{2}} role, {{3}} interview link. Leave blank to invite by email only.">
            <input value={waInterviewTemplate} onChange={(e) => setWaInterviewTemplate(e.target.value)} placeholder="video_interview_invite" className={inputCls} />
          </Field>
          <Field label="Thank-you message after the interview" hint="An approved template with 2 body variables: {{1}} greeting, {{2}} role. Sent once on WhatsApp to people who answer every question. Leave blank to send nothing.">
            <input value={waThanksTemplate} onChange={(e) => setWaThanksTemplate(e.target.value)} placeholder="interview_completed" className={inputCls} />
          </Field>
          <Field label="Speech-to-text key" hint={cfg?.transcriptionKeyMasked ? `Saved: ${cfg.transcriptionKeyMasked}. Leave blank to keep.` : 'OpenAI or Gemini key. Not needed if your main AI key is one of these. Without it, recordings can be watched but are not scored.'}>
            <input type="password" value={transcriptionKey} onChange={(e) => setTranscriptionKey(e.target.value)} placeholder="sk-… or AIza…" className={inputCls} autoComplete="off" />
          </Field>
        </div>
        <button onClick={saveInterview} disabled={busy === 'saveInterview'} className={`${btnPrimary} mt-3`}>
          {busy === 'saveInterview' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save
        </button>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-3">Turn interviews on, and choose questions and the minimum score, in each job’s settings.</p>
      </div>

      {/* Form → Job mapping */}
      <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2"><Link2 size={14} className="text-brand-500" /> Lead form → Job mapping</h3>
          <button onClick={loadForms} disabled={busy === 'forms' || !cfg?.metaConfigured} className={btnGhost}>
            {busy === 'forms' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Load forms
          </button>
        </div>
        {forms === null ? (
          <p className="text-[11px] text-slate-400">Load your Page's lead forms, then map each to the job its applicants should land under.</p>
        ) : forms.length === 0 ? (
          <p className="text-[11px] text-slate-400">No lead forms found on this Page.</p>
        ) : (
          <div className="space-y-2">
            {forms.map((f) => {
              const linkedJob = jobs.find((j) => j.metaFormId === f.id);
              return (
                <div key={f.id} className="flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 rounded-xl border border-slate-200/70 dark:border-darkBorder/70 bg-slate-50/50 dark:bg-slate-900/30">
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">{f.name}</div>
                    <div className="text-[9px] text-slate-400">Form {f.id}{f.status ? ` · ${f.status}` : ''}</div>
                  </div>
                  <select
                    value={linkedJob?._id || ''}
                    onChange={(e) => {
                      const jobId = e.target.value;
                      if (jobId) mapForm(jobId, f.id);        // link this form to the chosen job
                      else if (linkedJob) mapForm(linkedJob._id, null); // unlink
                    }}
                    disabled={busy.startsWith('map:')}
                    className="text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-darkBorder rounded-lg px-2 py-1.5 text-slate-700 dark:text-slate-300 max-w-[220px]"
                  >
                    <option value="">— not linked —</option>
                    {jobs.map((j) => (
                      <option key={j._id} value={j._id} disabled={j.metaFormId && j.metaFormId !== f.id}>
                        {j.title}{j.metaFormId && j.metaFormId !== f.id ? ' (linked elsewhere)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Sync */}
      <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">Sync leads</h3>
          <p className="text-[11px] text-slate-400">
            Runs automatically every ~5 min. Last sync: {cfg?.metaLastSyncedAt ? new Date(cfg.metaLastSyncedAt).toLocaleString() : 'never'}.
          </p>
        </div>
        <button onClick={syncNow} disabled={busy === 'sync' || !cfg?.metaConfigured} className={btnPrimary}>
          {busy === 'sync' ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Sync now
        </button>
      </div>
    </div>
  );
};

const inputCls = 'w-full text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-darkBorder rounded-lg px-3 py-2 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-500/30';
const btnPrimary = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 disabled:opacity-40 transition';
const btnGhost = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 bg-white dark:bg-darkCard border border-slate-200 dark:border-darkBorder hover:text-brand-500 disabled:opacity-40 transition';

const Field = ({ label, hint, children }) => (
  <div>
    <label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide block mb-1">{label}</label>
    {children}
    {hint && <p className="text-[9px] text-slate-400 mt-1">{hint}</p>}
  </div>
);

export default IntegrationsPanel;
