// An issue given to a QA carries this label; the board's QA field names who
// (the QA page, src/widgets/qa.ts, and Today's To test, src/widgets/today.ts).

export const QA_LABEL = 'qa-assigned';

/** Labels compare as GitHub does, whatever the case. */
export const hasQaLabel = (labels: string[]) => labels.some((l) => l.toLowerCase() === QA_LABEL);
