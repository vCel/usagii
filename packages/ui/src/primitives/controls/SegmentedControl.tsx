/**
 * @primitive SegmentedControl
 * @invariants
 * - Pill-track mutually exclusive control with roving tabIndex, Arrow/Home/End navigation, and inline status/error notes.
 * @consumers Settings forms, mode switchers, filter toolbars
 */
export {
  SegmentedControl,
  type SegmentedControlProps,
  type SegmentOption,
} from '../../components/primitives/SegmentedControl';
