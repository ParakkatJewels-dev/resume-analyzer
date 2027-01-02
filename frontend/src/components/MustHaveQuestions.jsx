import React from 'react';

// Short questions every applicant answers before the interview. `answers` is a
// map of question → answer.
const MustHaveQuestions = ({ questions, answers, onChange }) => (
  <div className="space-y-4 text-left">
    {questions.map(({ question, type }, i) => (type === 'yes' ? (
      <fieldset key={question}>
        <legend className="text-sm font-medium leading-relaxed">{question}</legend>
        <div className="grid grid-cols-2 gap-3 mt-2">
          {['Yes', 'No'].map((value) => (
            <label key={value} className={`min-h-11 flex items-center justify-center gap-2 border text-sm cursor-pointer ${answers[question] === value ? 'border-[#8a6d3f] bg-[#8a6d3f]/10 font-semibold' : 'luxury-border-thin'}`}>
              <input type="radio" required name={`must-${i}`} value={value} checked={answers[question] === value} onChange={() => onChange(question, value)} className="accent-[#8a6d3f]" /> {value}
            </label>
          ))}
        </div>
      </fieldset>
    ) : (
      <label key={question} className="block text-sm font-medium leading-relaxed">
        {question}
        <input type="text" inputMode="decimal" required pattern="[0-9,. ]{1,14}" title="Numbers only" value={answers[question] || ''} onChange={(e) => onChange(question, e.target.value)}
          placeholder="Numbers only" className="w-full h-12 mt-2 px-4 border text-base font-normal luxury-input focus:outline-none" />
      </label>
    )))}
  </div>
);

export const mustHavePayload = (questions, answers) => JSON.stringify(questions.map(({ question }) => ({ question, answer: answers[question] || '' })));
export const mustHavesDone = (questions, answers) => questions.every(({ question }) => String(answers[question] || '').trim());

export default MustHaveQuestions;
