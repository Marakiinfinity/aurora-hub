// An issue waiting for its reporter (the person who opened it) to answer: the
// board column it waits in. The Hub reads the reporter's latest comment on
// those issues (src/sync/repo-store.ts) for the Control room's "the reporter
// answered" and "no answer" (src/widgets/my-work.ts).

export const FOR_REPORTER = 'Waiting for user response';
