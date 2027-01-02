import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { usePosterExtraction } from '../context/PosterExtractionContext';
import LocationSearchInput from '../components/LocationSearchInput';
import FormSection from '../components/FormSection';
import QuizBuilder from '../components/QuizBuilder';
import InterviewSettingsFields, { MustHaveFields, defaultInterview, interviewLength, toRows } from '../components/InterviewSettingsFields';
import JobBrief from '../components/JobBrief';
import PosterMaker from '../components/PosterMaker';
import { AlertCircle, CheckCircle2, ChevronLeft, FileText, Image as ImageIcon, ListChecks, Loader2, Mic, UploadCloud, Video, X } from 'lucide-react';

const splitList = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

const emptyForm = {
  title: '',
  department: '',
  location: '',
  employmentType: 'Full-time',
  salaryRange: '',
  experience: '',
  numberOpenings: 1,
  requiredSkills: '',
  preferredSkills: '',
  description: '',
  screeningQuestions: '', // one per line; shown on the public application form
};

// What every job needs before it can be posted, and the two people ask about most.
const REQUIRED = { title: 'Job title', department: 'Department', experience: 'Experience', requiredSkills: 'Skills', description: 'Job description' };
const ASK = ['department', 'location', 'salaryRange', 'experience'];
const AUTO_QUESTIONS = 3; // written without asking, together with the job

const JobForm = () => {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { user } = useAuth();
  const isHR = ['Admin', 'Recruiter'].includes(user?.role);

  const [settings, setSettings] = useState({ departments: [], locations: [] });
  const [formData, setFormData] = useState(emptyForm);
  const [quiz, setQuiz] = useState({ timeLimitMinutes: '', questions: [] });
  const [interview, setInterview] = useState(defaultInterview);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [started, setStarted] = useState(isEdit); // a new job begins with one box only
  const [open, setOpen] = useState({ brief: !isEdit });
  const [drafted, setDrafted] = useState(null); // { ask, missing, leftOut } after AI filled the form
  const [places, setPlaces] = useState([]); // where earlier jobs were
  const [writer, setWriter] = useState({ writing: false, error: '' });
  const toggle = (id) => (isOpen) => setOpen((o) => ({ ...o, [id]: isOpen }));

  // AI poster extraction lives in a root-level context so the operation (and its
  // result) survives navigating away from this form mid-extraction.
  const poster = usePosterExtraction();

  // Bottom-right toast notification
  const [toast, setToast] = useState({ type: '', message: '' });

  // Auto-dismiss the toast after a few seconds.
  useEffect(() => {
    if (!toast.message) return undefined;
    const t = setTimeout(() => setToast({ type: '', message: '' }), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // Anyone (incl. Hiring Managers) may create a new opening, but only
  // Admin/Recruiter may edit an existing one.
  useEffect(() => {
    if (user && isEdit && !isHR) navigate('/jobs', { replace: true });
  }, [user, isHR, isEdit, navigate]);

  useEffect(() => {
    const load = async () => {
      try {
        const sRes = await api.get('/settings');
        const s = sRes.data.success ? sRes.data.data : { departments: [], locations: [] };
        setSettings(s);

        if (isEdit) {
          const jRes = await api.get(`/jobs/${id}`);
          if (jRes.data.success) {
            const job = jRes.data.data;
            setFormData({
              title: job.title || '',
              department: job.department || '',
              location: job.location || '',
              employmentType: job.employmentType || 'Full-time',
              salaryRange: job.salaryRange || '',
              experience: job.experience || '',
              numberOpenings: job.numberOpenings || 1,
              requiredSkills: (job.requiredSkills || []).join(', '),
              preferredSkills: (job.preferredSkills || []).join(', '),
              description: job.description || '',
              screeningQuestions: (job.screeningQuestions || []).join('\n'),
            });
            const q = job.quiz && job.quiz.questions ? job.quiz : { timeLimitMinutes: '', questions: [] };
            setQuiz({ timeLimitMinutes: q.timeLimitMinutes || '', questions: q.questions || [] });
            setInterview({ ...defaultInterview, ...job.interviewConfig, questions: toRows(job.interviewConfig?.questions || []) });
          } else {
            setError('Job not found.');
          }
        } else {
          // Only a shortcut, so the form works without it.
          api.get('/jobs').then((res) => setPlaces([...new Set((res.data.data || []).map((j) => j.location).filter(Boolean))].slice(0, 4))).catch(() => {});
        }
      } catch (err) {
        console.error(err);
        setError('Failed to load form data.');
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [id, isEdit]);

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  // Upload a hiring poster; the AI extraction runs in the shared context so it
  // isn't lost if the user navigates away before it finishes.
  const handlePosterUpload = (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file
    if (!file) return;
    setError('');
    poster.extractPoster(file);
  };

  const writeQuestions = async (job, settingsNow, count) => {
    const { room } = interviewLength(settingsNow);
    setWriter({ writing: true, error: '' });
    try {
      const { data } = await api.post('/jobs/interview-questions', { job, brief: settingsNow.brief, count: Math.max(1, Math.min(Number(count) || 1, room)), used: settingsNow.questions.map((q) => q.text) });
      setInterview((now) => ({ ...now, questions: [...now.questions, ...toRows(data.data.questions)].slice(0, 20) }));
      setWriter({ writing: false, error: '' });
    } catch (err) {
      setWriter({ writing: false, error: err.response?.data?.message || 'Could not write questions. Please try again.' });
    }
  };
  const forAi = (form) => ({ title: form.title, experience: form.experience, description: form.description, requiredSkills: splitList(form.requiredSkills) });

  // AI filled in a job, from the recruiter's words or an old poster. It replaces what
  // is in the form, but never with an empty value, and then only asks for what is
  // missing. Questions and checks someone already has are left alone.
  const applyDraft = ({ job, mustHaves = [], missing = [], leftOut = [] }) => {
    if (formData.description.trim() && !window.confirm('Replace the job details in the form with the new ones?')) return;
    const filled = Object.fromEntries(Object.entries(job)
      .map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : value])
      .filter(([key, value]) => key in emptyForm && value));
    const next = { ...formData, ...filled };
    setFormData(next);
    if (mustHaves.length) setInterview((i) => (i.mustHaves.length ? i : { ...i, mustHaves }));
    if (!interview.questions.length && next.title) writeQuestions(forAi(next), interview, AUTO_QUESTIONS);
    setDrafted({ ask: ASK.filter((key) => !String(next[key]).trim()), missing, leftOut });
    setStarted(true);
    setOpen((o) => ({ posterSeen: o.posterSeen }));
  };

  // Apply a finished poster extraction to the form fields. This runs whether the
  // extraction completed while on this page or while the user was away and has
  // now returned to the Create Job form.
  useEffect(() => {
    if (isEdit || loading) return;
    if (poster.status === 'ready' && poster.result) {
      applyDraft({ job: poster.result });
      poster.consumeResult();
      setToast({ type: 'success', message: 'The job is filled from your poster. Please check it.' });
    } else if (poster.status === 'error' && poster.error) {
      setToast({ type: 'error', message: poster.error });
      poster.clear();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poster.status, poster.result, poster.error, loading, isEdit]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    // A box in a closed section cannot show what is wrong, so open it first.
    const wrong = e.currentTarget.querySelector('input:invalid, select:invalid, textarea:invalid');
    if (wrong) {
      for (let el = wrong.closest('details'); el; el = el.parentElement.closest('details')) el.open = true;
      requestAnimationFrame(() => wrong.reportValidity());
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payload = {
        ...formData,
        requiredSkills: formData.requiredSkills.split(',').map((s) => s.trim()).filter(Boolean),
        preferredSkills: formData.preferredSkills.split(',').map((s) => s.trim()).filter(Boolean),
        screeningQuestions: formData.screeningQuestions.split('\n').map((s) => s.trim()).filter(Boolean),
        quiz: {
          timeLimitMinutes: quiz.timeLimitMinutes ? Number(quiz.timeLimitMinutes) : null,
          questions: quiz.questions,
        },
        interviewConfig: { ...interview, questions: interview.questions.map(({ text, points, seconds }) => ({ text, points, seconds })) },
      };
      const res = isEdit ? await api.put(`/jobs/${id}`, payload) : await api.post('/jobs', payload);
      if (res.data.success) {
        navigate(`/jobs/${isEdit ? id : res.data.data._id}`);
      } else {
        setError('Could not save the job posting.');
        setSaving(false);
      }
    } catch (err) {
      console.error(err);
      setError(err.response?.data?.message || 'Error saving job posting.');
      setSaving(false);
    }
  };

  // Ensure the current value is always selectable, even if settings changed.
  const departments = settings.departments || [];
  const deptOptions = formData.department && !departments.includes(formData.department)
    ? [formData.department, ...departments]
    : departments;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <Loader2 size={28} className="animate-spin text-brand-500" />
      </div>
    );
  }

  const inputClass = 'w-full h-11 px-3 border border-slate-300 dark:border-darkBorder rounded-xl bg-white dark:bg-slate-900 text-sm text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500';
  const areaClass = inputClass.replace('h-11 px-3', 'p-3 leading-relaxed resize-y');
  const labelClass = 'block space-y-1 text-sm font-semibold text-slate-800 dark:text-slate-100';
  const hintClass = 'text-sm text-slate-600 dark:text-slate-400';
  const reading = poster.status === 'extracting';

  const missing = Object.entries(REQUIRED).filter(([key]) => !String(formData[key]).trim()).map(([, label]) => label);
  const length = interviewLength(interview);
  const questionCount = interview.questions.length + length.perCv || 3;
  const withCv = [
    interview.mustHaves.length && `${interview.mustHaves.length} must-have ${interview.mustHaves.length === 1 ? 'check' : 'checks'}`,
    formData.screeningQuestions.trim() && `${formData.screeningQuestions.trim().split('\n').length} open`,
    quiz.questions.length && `${quiz.questions.length} in the quiz`,
  ].filter(Boolean).join(', ');

  const department = (
    <select required name="department" value={formData.department} onChange={handleInputChange} className={inputClass}>
      <option value="">Choose a department</option>
      {deptOptions.map((d) => <option key={d} value={d}>{d}</option>)}
    </select>
  );
  const location = <LocationSearchInput value={formData.location} onChange={(val) => setFormData((f) => ({ ...f, location: val }))} placeholder="Start typing a city…" className={inputClass} />;
  const choices = (name, list) => list.length > 0 && (
    <span className="flex flex-wrap gap-2 pt-1">
      {list.map((value) => <button key={value} type="button" onClick={() => setFormData((f) => ({ ...f, [name]: value }))} className="min-h-9 px-3 text-left rounded-full border border-slate-300 dark:border-darkBorder text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50">{value}</button>)}
    </span>
  );
  const QUICK = {
    department: ['Which department?', department],
    location: ['Where is the job?', <React.Fragment key="l">{location}{choices('location', places)}</React.Fragment>],
    salaryRange: ['What is the salary? (you can leave it empty)', <input key="s" name="salaryRange" value={formData.salaryRange} onChange={handleInputChange} placeholder="₹25,000 to ₹35,000 a month" className={inputClass} />],
    experience: ['How much experience?', <React.Fragment key="e"><input name="experience" value={formData.experience} onChange={handleInputChange} placeholder="2+ years" className={inputClass} />{choices('experience', ['Freshers can apply', '1+ years', '2+ years', '5+ years'])}</React.Fragment>],
  };

  return (
    <div className="space-y-3 w-full pb-6 text-slate-700 dark:text-slate-300">
      <div className="p-5 bg-gradient-to-r from-brand-600 to-indigo-700 text-white rounded-2xl shadow-md flex items-center gap-3">
        <Link to="/jobs" aria-label="All jobs" className="h-10 w-10 shrink-0 flex items-center justify-center bg-white/10 hover:bg-white/20 border border-white/25 rounded-xl"><ChevronLeft size={17} /></Link>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{isEdit ? 'Edit job' : 'New job'}</h1>
          <p className="text-sm text-white/90">{isEdit ? 'Open only the part you want to change.' : started ? 'Check each part, then post the job.' : 'Tell us who you need. AI prepares the rest for you to check.'}</p>
        </div>
      </div>

      {error && <p role="alert" className="p-3.5 bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300 text-sm rounded-xl flex items-center gap-2"><AlertCircle size={16} className="shrink-0" /> {error}</p>}

      {/* Enter in a box must not post the job. */}
      <form onSubmit={handleSubmit} noValidate onKeyDown={(e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault(); }} className={started ? 'grid lg:grid-cols-[minmax(0,1fr)_19rem] gap-3 items-start' : ''}>
        <div className="space-y-3 min-w-0">
          <FormSection
            id="brief" icon={Mic} color="from-brand-500/15 to-indigo-500/5 text-brand-600 dark:text-brand-300" title="Who do you need?" open={!!open.brief} onToggle={toggle('brief')}
            purpose="Say the job, the place, the salary and the kind of person. Malayalam or English." summary={interview.brief}
          >
            <JobBrief value={interview.brief} onChange={(change) => setInterview((i) => ({ ...i, brief: change(i.brief) }))} onDraft={applyDraft} />
            {!started && (
              <div className="mt-5 pt-4 border-t border-slate-200 dark:border-darkBorder space-y-4">
                <div>
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">AI then prepares</p>
                  <ul className={`${hintClass} mt-1.5 flex flex-wrap gap-x-5 gap-y-1`}>
                    {['Job description', 'Poster', 'Must-have checks', 'Interview questions'].map((x) => <li key={x} className="flex items-center gap-1.5"><CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400" aria-hidden="true" /> {x}</li>)}
                  </ul>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className={`min-h-11 px-4 flex items-center gap-2 border border-slate-300 dark:border-darkBorder rounded-xl text-sm font-semibold focus-within:ring-2 focus-within:ring-brand-500/40 ${reading ? 'opacity-60' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}>
                    {reading ? <Loader2 size={15} className="animate-spin" /> : <UploadCloud size={15} />} {reading ? 'Reading your poster…' : 'Use an old poster instead'}
                    <input type="file" accept="image/*,.pdf" className="sr-only" disabled={reading} onChange={handlePosterUpload} />
                  </label>
                  <button type="button" onClick={() => { setStarted(true); setOpen({ details: true }); }} className="min-h-11 px-4 rounded-xl text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-800/50">Fill it in myself</button>
                </div>
              </div>
            )}
          </FormSection>

          {started && <>
            {drafted && (drafted.ask.length > 0 || drafted.missing.length > 0 || drafted.leftOut.length > 0) && (
              <section aria-labelledby="ask-title" className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl space-y-4">
                {drafted.ask.length > 0 && <>
                  <h2 id="ask-title" className="text-base font-bold text-slate-800 dark:text-slate-100">You did not mention these</h2>
                  <div className="grid sm:grid-cols-2 gap-4">
                    {drafted.ask.map((key) => <div key={key} role="group" aria-label={QUICK[key][0]} className={labelClass}><span className="block">{QUICK[key][0]}</span>{QUICK[key][1]}</div>)}
                  </div>
                </>}
                {drafted.missing.length > 0 && <div className="text-sm space-y-1"><p id={drafted.ask.length ? undefined : 'ask-title'} className="font-semibold text-slate-800 dark:text-slate-100">Applicants may also ask</p><ul className="list-disc pl-5">{drafted.missing.map((m) => <li key={m}>{m}</li>)}</ul><p>You can add the answers to the job description.</p></div>}
                {drafted.leftOut.length > 0 && <div className="text-sm space-y-1"><p className="font-semibold text-slate-800 dark:text-slate-100">Left out, because a job posting should not ask for it</p><ul className="list-disc pl-5">{drafted.leftOut.map((m) => <li key={m}>{m}</li>)}</ul></div>}
              </section>
            )}

            <FormSection
              id="details" icon={FileText} color="from-purple-500/15 to-indigo-500/5 text-purple-600 dark:text-purple-400" title="Job details" open={!!open.details} onToggle={toggle('details')}
              purpose="What applicants read on your careers page." need={missing.length ? `${missing.length} missing` : ''}
              summary={[formData.title, formData.location, formData.salaryRange, formData.experience].filter(Boolean).join(' · ')}
            >
              <div className="grid sm:grid-cols-2 gap-4">
                <label className={labelClass}>Job title<input required name="title" value={formData.title} onChange={handleInputChange} placeholder="Sales Executive" className={inputClass} /></label>
                <label className={labelClass}>Department{department}</label>
                <div className={labelClass}><span>Location</span>{location}</div>
                <label className={labelClass}>Salary<input name="salaryRange" value={formData.salaryRange} onChange={handleInputChange} placeholder="₹25,000 to ₹35,000 a month" className={inputClass} /></label>
                <label className={labelClass}>Experience<input required name="experience" value={formData.experience} onChange={handleInputChange} placeholder="2+ years" className={inputClass} /></label>
                <div className="grid grid-cols-2 gap-4">
                  <label className={labelClass}>Type<select name="employmentType" value={formData.employmentType} onChange={handleInputChange} className={inputClass}>{['Full-time', 'Part-time', 'Contract', 'Internship'].map((t) => <option key={t}>{t}</option>)}</select></label>
                  <label className={labelClass}>People to hire<input type="number" min="1" name="numberOpenings" value={formData.numberOpenings} onChange={handleInputChange} className={inputClass} /></label>
                </div>
                <label className={labelClass}>Skills they must have, with commas<input required name="requiredSkills" value={formData.requiredSkills} onChange={handleInputChange} placeholder="Jewellery sales, good Malayalam" className={inputClass} /></label>
                <label className={labelClass}>Nice to have, with commas<input name="preferredSkills" value={formData.preferredSkills} onChange={handleInputChange} placeholder="Hindi, social media" className={inputClass} /></label>
                <label className={`${labelClass} sm:col-span-2`}>Job description<textarea required name="description" rows="9" value={formData.description} onChange={handleInputChange} placeholder="What the person will do, and who you are looking for." className={`${areaClass} font-normal`} /></label>
              </div>
            </FormSection>

            <FormSection
              id="poster" icon={ImageIcon} color="from-rose-500/15 to-orange-500/5 text-rose-600 dark:text-rose-400" title="Poster" open={!!open.poster} onToggle={(isOpen) => setOpen((o) => ({ ...o, poster: isOpen, posterSeen: o.posterSeen || isOpen }))}
              purpose="To share on Instagram, WhatsApp or in print." summary={formData.title.trim() ? 'Add a poster you love and AI makes yours in the same style.' : ''}
            >
              {formData.title.trim() ? <>
                <p className={`${hintClass} mb-3`}>The poster is not saved with the job, so download it before you leave.</p>
                {(open.poster || open.posterSeen) && <PosterMaker job={{ ...formData, requiredSkills: splitList(formData.requiredSkills) }} />}
              </> : <p className={hintClass}>Your poster appears here once the job has a title.</p>}
            </FormSection>

            <FormSection
              id="with-cv" icon={ListChecks} color="from-amber-500/15 to-orange-500/5 text-amber-700 dark:text-amber-400" title="Questions with the CV" open={!!open.withCv} onToggle={toggle('withCv')}
              purpose="Answered when someone applies, to see quickly who fits." summary={withCv || 'None. This is optional.'}
            >
              <div className="space-y-6">
                <MustHaveFields value={interview} onChange={setInterview} />
                <label className={labelClass}>Open questions (optional), one per line<textarea name="screeningQuestions" rows="3" value={formData.screeningQuestions} onChange={handleInputChange} placeholder={'Why do you want this role?\nWhen can you start?'} className={`${areaClass} font-normal`} /></label>
                <QuizBuilder quiz={quiz} setQuiz={setQuiz} />
              </div>
            </FormSection>

            <FormSection
              id="interview" icon={Video} color="from-sky-500/15 to-blue-500/5 text-sky-700 dark:text-sky-400" title="Video interview" open={!!open.interview} onToggle={toggle('interview')}
              purpose="Questions people answer on video. AI scores them for you." busy={writer.writing ? 'Writing questions…' : ''} need={writer.error ? 'Questions not written' : ''}
              summary={`${questionCount} questions, up to ${length.minutes} minutes. ${interview.enabled ? `Sent automatically from a CV score of ${interview.minScore}.` : 'You choose who is invited.'}`}
            >
              <InterviewSettingsFields value={interview} onChange={setInterview} writer={{ ...writer, write: writeQuestions }} job={forAi(formData)} />
            </FormSection>
          </>}
        </div>

        {started && (
          <aside aria-label="Post the job" className="sticky bottom-0 lg:top-0 lg:bottom-auto p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark space-y-3">
            <p role="status" className={`text-sm ${missing.length ? 'text-amber-800 dark:text-amber-300' : 'text-slate-700 dark:text-slate-300'}`}>
              {missing.length ? <><strong>Still needed:</strong> {missing.join(', ')}</> : <><strong className="text-emerald-700 dark:text-emerald-400">{isEdit ? 'Ready to save.' : 'Ready to post.'}</strong> {isEdit ? '' : 'Please read the job details once. Posting shows the job on your careers page. Nobody is messaged.'}</>}
            </p>
            <div className="flex lg:flex-col gap-2">
              <button type="submit" disabled={saving || writer.writing} className="flex-1 min-h-11 px-4 flex items-center justify-center gap-2 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 disabled:opacity-60 rounded-xl transition">{(saving || writer.writing) && <Loader2 size={15} className="animate-spin" />} {writer.writing ? 'Writing questions…' : isEdit ? 'Save changes' : 'Post job'}</button>
              <button type="button" onClick={() => navigate(isEdit ? `/jobs/${id}` : '/jobs')} className="min-h-11 px-4 text-sm font-semibold rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition">Cancel</button>
            </div>
          </aside>
        )}
      </form>

      {/* Bottom-right toast for poster-extraction feedback */}
      {toast.message && (
        <div className="fixed bottom-6 right-6 z-50 w-full max-w-md px-3 animate-in fade-in slide-in-from-bottom-4 duration-200">
          <div className={`flex items-center gap-2.5 px-4 py-3 rounded-xl text-xs shadow-xl border bg-white dark:bg-slate-900 ${
            toast.type === 'success'
              ? 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
              : 'border-rose-500/30 text-rose-600 dark:text-rose-400'
          }`}>
            {toast.type === 'success'
              ? <CheckCircle2 size={15} className="text-emerald-500 flex-shrink-0" />
              : <AlertCircle size={15} className="text-rose-500 flex-shrink-0" />}
            <span className="font-medium flex-1">{toast.message}</span>
            <button
              onClick={() => setToast({ type: '', message: '' })}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition flex-shrink-0"
              aria-label="Dismiss"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default JobForm;
