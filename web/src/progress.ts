// How far an epic or a milestone is, and when it is due, said one way on the Board, the
// Epics and Milestones cards and their pages.

/** "20 of 27 closed". */
export const closedOf = (done: number, total: number) => `${done} of ${total} closed`;

/** "Jan 12, 2027", as a milestone's due date reads everywhere. */
export const dueDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
