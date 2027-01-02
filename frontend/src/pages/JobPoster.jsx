import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronLeft, Loader2 } from 'lucide-react';
import api from '../services/api';
import PosterMaker from '../components/PosterMaker';

const JobPoster = () => {
  const { id } = useParams();
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.get(`/jobs/${id}`).then((res) => setJob(res.data.data)).catch(() => setError('Could not load this job.')); }, [id]);

  return (
    <div className="space-y-4 max-w-5xl mx-auto text-slate-700 dark:text-slate-300">
      <div className="flex items-center gap-3">
        <Link to={`/jobs/${id}`} aria-label="Back to the job" className="p-2 border border-slate-200 dark:border-darkBorder rounded-xl"><ChevronLeft size={16} /></Link>
        <h2 className="text-xl font-extrabold text-slate-800 dark:text-slate-100">Job poster</h2>
      </div>
      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
      {job ? <PosterMaker job={job} /> : !error && <Loader2 size={24} className="animate-spin text-brand-500 mx-auto my-20" />}
    </div>
  );
};

export default JobPoster;
