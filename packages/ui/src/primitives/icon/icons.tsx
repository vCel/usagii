/**
 * @primitive icon/icons
 * @invariants
 * - Exports semantic named icon components that wrap Hugeicons glyphs via the shared `<Icon />` primitive.
 * - Zero imports from `features/*` or `adapters/*`; icon names and glyph choices stay domain-agnostic.
 * @consumers Features and components across `packages/ui`, plus `packages/ui/test/icon-primitive.test.tsx`
 */
import {
  Activity01Icon,
  Add01Icon,
  AddCircleIcon,
  ArchiveArrowUpIcon,
  ArchiveIcon,
  ArrowDataTransferVerticalIcon,
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowLeft01Icon,
  ArrowLeft02Icon,
  ArrowMoveDownLeftIcon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  ArrowUp02Icon,
  ArrowUpDownIcon,
  Attachment01Icon,
  BookmarkAdd01Icon,
  Brain01Icon,
  BubbleChatIcon,
  Cancel01Icon,
  CheckListIcon,
  Clock01Icon,
  CodeIcon,
  CommandLineIcon,
  CompassIcon,
  ComputerIcon,
  Copy01Icon,
  CpuIcon,
  DashboardSpeed01Icon,
  Delete02Icon,
  Download01Icon,
  DragDropVerticalIcon,
  Edit02Icon,
  Eraser01Icon,
  File01Icon,
  File02Icon,
  FlashIcon,
  Folder01Icon,
  FolderAddIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitCommitIcon,
  GitForkIcon,
  GitPullRequestIcon,
  Globe02Icon,
  HandIcon,
  HistoryIcon,
  Home09Icon,
  IdeaIcon,
  Image01Icon,
  InformationCircleIcon,
  KeyboardIcon,
  LaptopIcon,
  Layers01Icon,
  LayoutTwoColumnIcon,
  LayoutTwoRowIcon,
  LeftToRightListBulletIcon,
  LinkSquare01Icon,
  LockIcon,
  Maximize01Icon,
  Maximize02Icon,
  MessageAdd01Icon,
  Mic01Icon,
  Minimize01Icon,
  MinusSignIcon,
  Moon02Icon,
  MoreHorizontalIcon,
  PackageIcon,
  PaintBoardIcon,
  PencilEdit01Icon,
  PencilEdit02Icon,
  PencilLineIcon,
  PinIcon,
  Plug01Icon,
  PuzzleIcon,
  QuoteDownIcon,
  RefreshCwIcon,
  RefreshIcon,
  RoboticIcon,
  RotateClockwiseIcon,
  Search01Icon,
  Settings01Icon,
  Shield01Icon,
  ShieldEnergyIcon,
  SidebarLeftIcon,
  SidebarRightIcon,
  SlidersHorizontalIcon,
  SmartPhone01Icon,
  SparklesIcon,
  SquareIcon,
  SquareUnlock01Icon,
  StarIcon,
  Sun01Icon,
  Target01Icon,
  TestTube01Icon,
  TextFontIcon,
  TextWrapIcon,
  ThumbsUpIcon,
  Tick02Icon,
  Undo02Icon,
  Video01Icon,
  VolumeHighIcon,
  WorkflowSquare01Icon,
  Wrench01Icon,
  ZoomInAreaIcon,
  ZoomOutAreaIcon,
} from '@hugeicons/core-free-icons';
import type { JSX } from '@solidjs/web';
import { Icon, type IconOpticalOffset, type IconProps, type IconSvgElement } from './Icon';

export type SemanticIconProps = Omit<IconProps, 'icon'>;

function makeIcon(
  svg: IconSvgElement,
  defaultOpticalOffset?: IconOpticalOffset,
): (props: SemanticIconProps) => JSX.Element {
  return (props: SemanticIconProps) => (
    <Icon icon={svg} opticalOffset={props.opticalOffset ?? defaultOpticalOffset} {...props} />
  );
}

export const Activity = makeIcon(Activity01Icon);
export const Archive = makeIcon(ArchiveIcon);
/** @primitive ArchiveArrowUp @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `GitWorkspace` (pop stash). */
export const ArchiveArrowUp = makeIcon(ArchiveArrowUpIcon);
/** @primitive ArrowDataTransferVertical @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `GitWorkspace` (sync menu). */
export const ArrowDataTransferVertical = makeIcon(ArrowDataTransferVerticalIcon);
export const ArrowDown = makeIcon(ArrowDown02Icon, { y: 0.5 });
export const ArrowLeft = makeIcon(ArrowLeft02Icon, { x: -0.5 });
export const ArrowRight = makeIcon(ArrowRight02Icon, { x: 0.5 });
export const ArrowUp = makeIcon(ArrowUp02Icon, { y: -0.5 });
export const ArrowUpDown = makeIcon(ArrowUpDownIcon);
export const BookmarkPlus = makeIcon(BookmarkAdd01Icon);
export const Bot = makeIcon(RoboticIcon, { y: -0.5 });
export const Brain = makeIcon(Brain01Icon);
export const Check = makeIcon(Tick02Icon);
export const ChevronDown = makeIcon(ArrowDown01Icon, { y: 0.5 });
export const ChevronLeft = makeIcon(ArrowLeft01Icon, { x: -0.5 });
export const ChevronRight = makeIcon(ArrowRight01Icon, { x: 0.5 });
export const CirclePlus = makeIcon(AddCircleIcon);
export const Clock = makeIcon(Clock01Icon);
export const Code = makeIcon(CodeIcon);
export const Columns2 = makeIcon(LayoutTwoColumnIcon);
export const Compass = makeIcon(CompassIcon);
export const Copy = makeIcon(Copy01Icon);
export const CornerDownLeft = makeIcon(ArrowMoveDownLeftIcon);
export const Cpu = makeIcon(CpuIcon);
export const Download = makeIcon(Download01Icon);
export const Ellipsis = makeIcon(MoreHorizontalIcon);
export const Eraser = makeIcon(Eraser01Icon);
export const ExternalLink = makeIcon(LinkSquare01Icon);
export const File = makeIcon(File01Icon);
export const FileText = makeIcon(File02Icon);
export const FlaskConical = makeIcon(TestTube01Icon);
export const Folder = makeIcon(Folder01Icon);
export const FolderOpen = makeIcon(FolderOpenIcon);
export const FolderPlus = makeIcon(FolderAddIcon);
export const Gauge = makeIcon(DashboardSpeed01Icon);
export const GitBranch = makeIcon(GitBranchIcon);
export const GitCommitHorizontal = makeIcon(GitCommitIcon);
export const GitPullRequest = makeIcon(GitPullRequestIcon);
export const Globe = makeIcon(Globe02Icon);
export const History = makeIcon(HistoryIcon);
export const Home = makeIcon(Home09Icon);
export const Lightbulb = makeIcon(IdeaIcon, { y: -0.5 });
export const GripVertical = makeIcon(DragDropVerticalIcon);
export const Hand = makeIcon(HandIcon);
export const Image = makeIcon(Image01Icon);
export const Info = makeIcon(InformationCircleIcon);
export const Keyboard = makeIcon(KeyboardIcon);
export const Laptop = makeIcon(LaptopIcon);
export const Layers = makeIcon(Layers01Icon);
export const ListChecks = makeIcon(CheckListIcon);
export const ListTree = makeIcon(LeftToRightListBulletIcon);
export const Lock = makeIcon(LockIcon);
export const LockOpen = makeIcon(SquareUnlock01Icon);
export const Maximize = makeIcon(Maximize01Icon);
export const Maximize2 = makeIcon(Maximize02Icon);
export const MessageSquare = makeIcon(BubbleChatIcon);
export const MessageSquarePlus = makeIcon(MessageAdd01Icon);
export const MessageSquareQuote = makeIcon(QuoteDownIcon);
export const Mic = makeIcon(Mic01Icon);
export const Minimize = makeIcon(Minimize01Icon);
export const Minus = makeIcon(MinusSignIcon);
export const Monitor = makeIcon(ComputerIcon);
export const Moon = makeIcon(Moon02Icon, { x: -0.5 });
export const Package = makeIcon(PackageIcon);
export const Palette = makeIcon(PaintBoardIcon);
export const PanelLeft = makeIcon(SidebarLeftIcon);
export const PanelRight = makeIcon(SidebarRightIcon);
/** @primitive Paperclip @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `GitWorkspace` (line-comment attach). */
export const Paperclip = makeIcon(Attachment01Icon);
export const Pencil = makeIcon(PencilEdit01Icon);
/** @primitive PencilLine @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `QueuedFollowUpStrip`, `PendingSteersList` (edit queued message). */
export const PencilLine = makeIcon(PencilLineIcon);
export const PenLine = makeIcon(PencilEdit02Icon);
export const Pin = makeIcon(PinIcon);
export const Plug = makeIcon(Plug01Icon);
export const Plus = makeIcon(Add01Icon);
export const Puzzle = makeIcon(PuzzleIcon);
export const RefreshCw = makeIcon(RefreshCwIcon);
export const RotateCcw = makeIcon(Undo02Icon);
export const RotateCw = makeIcon(RefreshIcon);
export const RotateCwSquare = makeIcon(RotateClockwiseIcon);
export const Rows2 = makeIcon(LayoutTwoRowIcon);
export const Search = makeIcon(Search01Icon, { x: 0.5, y: 0.5 });
export const Settings = makeIcon(Settings01Icon);
export const ShieldCheck = makeIcon(Shield01Icon, { y: -0.5 });
export const ShieldAlert = makeIcon(ShieldEnergyIcon, { y: -0.5 });
export const SlidersHorizontal = makeIcon(SlidersHorizontalIcon);
export const Smartphone = makeIcon(SmartPhone01Icon);
export const Sparkles = makeIcon(SparklesIcon, { x: -0.5, y: 0.5 });
export const Split = makeIcon(GitForkIcon);
export const Square = makeIcon(SquareIcon);
export const SquarePen = makeIcon(Edit02Icon);
export const SquareTerminal = makeIcon(CommandLineIcon);
export const Star = makeIcon(StarIcon, { y: 0.75 });
export const Sun = makeIcon(Sun01Icon);
export const Target = makeIcon(Target01Icon);
export const Terminal = makeIcon(CommandLineIcon);
export const ThumbsUp = makeIcon(ThumbsUpIcon);
export const Trash2 = makeIcon(Delete02Icon);
export const Type = makeIcon(TextFontIcon);
/** @primitive TextWrap @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `GitWorkspace` (wrap lines toggle). */
export const TextWrap = makeIcon(TextWrapIcon);
export const Video = makeIcon(Video01Icon);
export const Volume2 = makeIcon(VolumeHighIcon);
export const Workflow = makeIcon(WorkflowSquare01Icon);
export const Wrench = makeIcon(Wrench01Icon);
export const X = makeIcon(Cancel01Icon);
export const Zap = makeIcon(FlashIcon);
export const ZoomIn = makeIcon(ZoomInAreaIcon);
export const ZoomOut = makeIcon(ZoomOutAreaIcon);
