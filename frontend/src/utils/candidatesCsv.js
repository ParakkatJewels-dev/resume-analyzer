// The candidate list as CSV text. A file held for review is named as such, so an
// export can never read as if the applicant had been rejected.
export function candidatesCsv(list) {
  const headers = ['Name', 'Email', 'Phone', 'Location', 'Salary Expectation', 'Target Role', 'Department', 'Status', 'AI Analysis', 'AI Verdict', 'Overall Score', 'Match %', 'Skills', 'Applied'];
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = list.map((c) =>
    [
      c.name,
      c.email,
      c.phone || '',
      c.currentLocation || '',
      c.salaryExpectation || '',
      c.jobId?.title || '',
      c.jobId?.department || '',
      c.status,
      { completed: 'Done', failed: 'Failed', needs_review: 'File needs review' }[c.analysisStatus] || 'In progress',
      c.aiAnalysis?.screeningVerdict || '',
      c.aiAnalysis?.overallScore ?? '',
      c.aiAnalysis?.matchPercentage ?? '',
      (c.skills || []).join('; '),
      c.createdAt ? new Date(c.createdAt).toLocaleDateString() : '',
    ]
      .map(esc)
      .join(',')
  );
  // Prepend a BOM so Excel reads UTF-8 correctly.
  return '﻿' + [headers.join(','), ...rows].join('\n');
}
