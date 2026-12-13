/** Independent of course unlocks. Only summaries survive navigation; no raw performance data. */
export interface StudyRecord {
  attempts: number;
  stars: number;
  due: number;
  weak: number | null;
}
export type StudyBook = Record<string, StudyRecord>;
const KEY = 'yuegan.study.v1';

export function readBook(): StudyBook {
  const result: StudyBook = {};
  try {
    const data = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    for (const [id, entry] of Object.entries(data)) {
      const r = entry as StudyRecord;
      if (r && Number.isSafeInteger(r.attempts) && r.attempts > 0 &&
          [0, 1, 2, 3].includes(r.stars) && Number.isFinite(r.due) &&
          (r.weak === null || Number.isSafeInteger(r.weak))) result[id] = r;
    }
  } catch { /* Restricted storage or malformed data: stay playable. */ }
  return result;
}

export function saveBook(book: StudyBook | null): boolean {
  try {
    if (book) localStorage.setItem(KEY, JSON.stringify(book));
    else localStorage.removeItem(KEY);
    return true;
  } catch { return false; }
}

/** One star for notes, two for a clean take, three for a clean take without prompts. */
export function recordTake(previous: StudyRecord | undefined, issue: string, index: number,
  blind: boolean, now: number): StudyRecord {
  const clean = issue === 'none';
  const earned = clean ? (blind ? 3 : 2) : ['wrong', 'extra', 'missing'].includes(issue) ? 0 : 1;
  return {
    attempts: (previous?.attempts ?? 0) + 1,
    stars: Math.max(earned, previous?.stars ?? 0),
    weak: clean ? null : index,
    due: now + (clean ? (blind ? 7 : 3) : 1) * 86400000,
  };
}
