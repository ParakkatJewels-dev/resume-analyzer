import React from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Layers } from 'lucide-react';

const tooltip = { contentStyle: { backgroundColor: '#1e293b', borderColor: '#334155', borderRadius: '12px', color: '#f8fafc', fontSize: '12px' }, itemStyle: { color: '#f8fafc' } };
const grid = <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#94a3b8" strokeOpacity={0.3} />;
const axis = { tick: { fontSize: 11 }, stroke: '#94a3b8' };

export const Panel = ({ title, note, action, className = '', children }) => (
  <section aria-label={title} className={`p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark flex flex-col ${className}`}>
    <div className="flex items-start justify-between gap-3 mb-3">
      <div>
        <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">{title}</h2>
        {note && <p className="text-xs text-slate-600 dark:text-slate-400">{note}</p>}
      </div>
      {action}
    </div>
    {children}
  </section>
);

const Empty = () => (
  <div className="h-full flex flex-col items-center justify-center text-center gap-2 bg-slate-50 dark:bg-slate-900/20 rounded-xl">
    <Layers className="text-slate-400 dark:text-slate-600" size={28} aria-hidden="true" />
    <p className="text-xs text-slate-600 dark:text-slate-400">This fills up when people apply.</p>
  </div>
);

export const TrendChart = ({ data }) => (
  <div className="h-72">
    {data.length ? (
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
          <defs>
            {[['apps', '#6366f1'], ['hires', '#10b981']].map(([id, color]) => (
              <linearGradient key={id} id={`fill-${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor={color} stopOpacity={0.2} /><stop offset="95%" stopColor={color} stopOpacity={0} /></linearGradient>
            ))}
          </defs>
          {grid}
          <XAxis dataKey="month" {...axis} /><YAxis allowDecimals={false} {...axis} />
          <Tooltip {...tooltip} /><Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
          <Area type="monotone" dataKey="Applications" name="Applied" stroke="#6366f1" strokeWidth={2} fill="url(#fill-apps)" />
          <Area type="monotone" dataKey="Hired" stroke="#10b981" strokeWidth={2} fill="url(#fill-hires)" />
        </AreaChart>
      </ResponsiveContainer>
    ) : <Empty />}
  </div>
);

// `data`: [{ name, value, color }], one entry for each hiring step.
export const StepsDonut = ({ data }) => (
  <>
    <div className="h-52">
      {data.some((d) => d.value) ? (
        <ResponsiveContainer width="100%" height="100%">
          <PieChart><Pie data={data} innerRadius="62%" outerRadius="90%" paddingAngle={2} dataKey="value">{data.map((d) => <Cell key={d.name} fill={d.color} />)}</Pie><Tooltip {...tooltip} /></PieChart>
        </ResponsiveContainer>
      ) : <Empty />}
    </div>
    <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 mt-4 text-xs text-slate-700 dark:text-slate-300">
      {data.map((d) => <li key={d.name} className="flex items-center gap-2"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: d.color }} />{d.name}<strong className="tabular-nums">{d.value}</strong></li>)}
    </ul>
  </>
);

export const SkillsChart = ({ data }) => (
  <div className="h-72">
    {data.length ? (
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: 12, left: 8, bottom: 0 }}>
          <XAxis type="number" allowDecimals={false} {...axis} /><YAxis type="category" dataKey="name" width={130} {...axis} />
          <Tooltip {...tooltip} cursor={{ fill: '#94a3b8', fillOpacity: 0.12 }} />
          <Bar dataKey="value" name="People" fill="#6366f1" radius={[0, 4, 4, 0]} barSize={16} />
        </BarChart>
      </ResponsiveContainer>
    ) : <Empty />}
  </div>
);
