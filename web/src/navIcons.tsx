// Each page's icon (web/src/nav.ts): its card's, where it has one.

import {
  IconActivity,
  IconBriefcaseFilled,
  IconBugFilled,
  IconGift,
  IconGitPullRequest,
  IconHammer,
  IconHandFinger,
  IconLayoutGrid,
  IconLayoutKanbanFilled,
  IconListCheck,
  IconMapPinFilled,
  IconSunHigh,
  IconUserCheck,
  type TablerIcon,
} from '@tabler/icons-react';

export const PAGE_ICONS: Record<string, TablerIcon> = {
  today: IconSunHigh,
  qa: IconUserCheck,
  'qa-team': IconUserCheck,
  contribute: IconHandFinger,
  offers: IconGift,
  dashboard: IconLayoutGrid,
  pulls: IconGitPullRequest,
  people: IconBriefcaseFilled,
  builds: IconHammer,
  board: IconLayoutKanbanFilled,
  epics: IconMapPinFilled,
  crashes: IconBugFilled,
  tasks: IconListCheck,
  activity: IconActivity,
};
