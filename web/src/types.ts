// The server's view models, shared with it (type-only: nothing of the
// server is bundled).

export type { Access, Exceptions, Level, Rule, Scope, ScopeException } from '../../src/access/access.js';
export type { ApiTokenInfo } from '../../src/auth/api-tokens.js';
export type { SessionUser } from '../../src/auth/sessions.js';
export type { OrgTeam } from '../../src/auth/team.js';
export type { AgentSession, SpanPlace } from '../../src/db/schema.js';
export type { IdeaStage } from '../../src/domain/ideas.js';
export type { Age, LaneId } from '../../src/domain/pipeline.js';
export type { TaskState } from '../../src/domain/plan-tasks.js';
export type { ProfileEntry, RankWhy } from '../../src/domain/priorities.js';
export type { StepOutcome, StepResult } from '../../src/domain/qa-runs.js';
export type { QueueEntry as ReviewQueueEntry } from '../../src/domain/review-queue.js';
export type { AccessAnswer, AccessLogin, AccessPerson, AccessRole, AccessTeam } from '../../src/http/access.js';
export type { BoardAnswer, BoardItem, TasksAnswer } from '../../src/http/browse.js';
export type { ClosingAnswer } from '../../src/http/closing.js';
export type { IdeasAnswer } from '../../src/http/ideas.js';
export type { ProfilesAnswer } from '../../src/http/people.js';
export type { PrCheck, PrDetail } from '../../src/http/pr-detail.js';
export type {
  HighlightPeopleAnswer,
  HighlightsAnswer,
  NamedItem,
  PrioritiesAnswer,
} from '../../src/http/priorities.js';
export type { RunView, TestBuild, TestPage } from '../../src/http/qa-runs.js';
export type { SearchAnswer } from '../../src/http/search.js';
export type { HubStatus } from '../../src/http/status.js';
export type { IdeaPr, IdeaView, Similar } from '../../src/ideas/store.js';
export type { BenchItem, BenchModel } from '../../src/widgets/bench.js';
export type { ClosingDecided, ClosingItem } from '../../src/widgets/closing.js';
export type { Collision } from '../../src/widgets/collisions.js';
export type {
  ClaimedIssue,
  ContributeModel,
  ContributePerson,
  OfferableIssue,
  OfferedIssue,
  TheirIssue,
} from '../../src/widgets/contribute.js';
export type {
  ControlRoomModel,
  FocusDue,
  LoadRow,
  PlanPerson,
  TeamLoad,
  TriageIssue,
} from '../../src/widgets/control-room.js';
export type { CrashesModel, CrashGroupView, CrashIssueView } from '../../src/widgets/crashes.js';
export type { EpicsModel, EpicView } from '../../src/widgets/epics.js';
export type { LiveAgent } from '../../src/widgets/live-agents.js';
export type { MergeQueueModel } from '../../src/widgets/merge-queue.js';
export type {
  DecisionsModel,
  MeModel,
  OutsideModel,
  PrView,
  QueueFocus,
  SnapshotIssue,
  UpItem,
  WidgetId,
  WidgetModel,
} from '../../src/widgets/model.js';
export type { MyEpic, MyEpicIssue } from '../../src/widgets/my-epics.js';
export type { MyMergedPr, MyPr, MyPrsModel } from '../../src/widgets/my-prs.js';
export type { MyWork, Stage, WorkItem } from '../../src/widgets/my-work.js';
export type {
  EpicPageModel,
  IssueDetail,
  IssueGroup,
  MilestonePageModel,
  PageIssue,
  PersonModel,
  PlacedPr,
} from '../../src/widgets/pages.js';
export type {
  ActivityModel,
  BoardModel,
  BuildsModel,
  MilestonesModel,
  ReleaseView,
  RunnersModel,
  TasksModel,
} from '../../src/widgets/phase2.js';
export type { PullLane, PullRow, PullsModel } from '../../src/widgets/pulls.js';
export type { QaAssign, QaIssue, QaPageModel, QaPerson } from '../../src/widgets/qa.js';
export type { ReleaseGroup, ReleasePr, ReleasesModel } from '../../src/widgets/releases.js';
export type { ReviewsModel } from '../../src/widgets/reviews.js';
export type { TodayGroup, TodayItem, TodayModel, TodaySession } from '../../src/widgets/today.js';
export type {
  TaskRisk,
  WaitingSession,
  WorkGithubItem,
  WorkIssue,
  WorkMachine,
  WorkModel,
  WorkPerson,
  WorkSession,
  WorkTask,
} from '../../src/widgets/work.js';
export type { ExplainedPr, PrGroup, YourMachine, YourWork } from '../../src/widgets/your-prs.js';
export type { Lane, LanePr, LaneSegment, LaneState, LanesModel } from '../../src/work/lanes.js';
