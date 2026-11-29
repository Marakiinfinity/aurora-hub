// Types of scripts/archive-tasks.mjs, for the tests.
export declare const ARCHIVE_HEADER: string[];
export declare function splitTasks(tasks: string): {
  kept: string;
  moved: Map<string, string[]>;
  held: number;
  eol: string;
};
export declare function mergeArchive(archive: string | null, moved: Map<string, string[]>, eol: string): string;
export declare function countTasks(block: string[]): number;
