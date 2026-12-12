import type { JSX } from '@solidjs/web';
import type { AnnotationShape } from '@usagii/shared';
import { For, Show } from 'solid-js';
import { Button, Input, SegmentedControl } from '../../components/primitives';
import { createPrimitiveId, usePrimitiveTranslate } from '../../components/primitives/shared';
import type { CatalogKey, SupportedLocale } from '../../i18n/types';
import type { PreviewAnnotationTool, PreviewSession } from '../../lib/preview-session';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';

export interface AnnotationOverlayProps {
  readonly session: PreviewSession;
  readonly locale?: SupportedLocale;
  readonly disabled?: boolean;
}

function toSvgCoord(norm: number): number {
  return Math.round(Math.max(0, Math.min(1, norm)) * 1000);
}

function renderShapeSvg(shape: AnnotationShape): JSX.Element {
  switch (shape.tool) {
    case 'box':
      return (
        <rect
          data-annotation-shape="box"
          x={toSvgCoord(shape.rect.x)}
          y={toSvgCoord(shape.rect.y)}
          width={Math.max(10, toSvgCoord(shape.rect.width))}
          height={Math.max(10, toSvgCoord(shape.rect.height))}
          class="fill-accent-subtle stroke-accent-solid stroke-icon"
        />
      );
    case 'freehand':
      return (
        <polyline
          data-annotation-shape="freehand"
          points={shape.points.map((p) => `${toSvgCoord(p.x)},${toSvgCoord(p.y)}`).join(' ')}
          class="fill-none stroke-accent-solid stroke-icon"
        />
      );
    case 'arrow':
      return (
        <line
          data-annotation-shape="arrow"
          x1={toSvgCoord(shape.from.x)}
          y1={toSvgCoord(shape.from.y)}
          x2={toSvgCoord(shape.to.x)}
          y2={toSvgCoord(shape.to.y)}
          class="stroke-accent-solid stroke-icon"
        />
      );
    case 'text':
      return (
        <text
          data-annotation-shape="text"
          x={toSvgCoord(shape.at.x)}
          y={toSvgCoord(shape.at.y)}
          class="fill-fg-primary font-ui text-body"
        >
          {shape.label}
        </text>
      );
  }
}

/** Accessible frozen-frame annotation canvas supporting pointer + keyboard placement across all 4 tools. */
export function AnnotationOverlay(props: AnnotationOverlayProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const instructionsId = createPrimitiveId('overlay-instructions');
  const cursorState = () => props.session.cursor();
  const isBlocked = () => Boolean(props.disabled) || !props.session.frozenFrame();

  const key = (id: string): CatalogKey => id as CatalogKey;

  const toolOptions: Array<{ value: PreviewAnnotationTool; label: string }> = [
    { value: 'box', label: t(key('preview.tools.box')) },
    { value: 'freehand', label: t(key('preview.tools.freehand')) },
    { value: 'arrow', label: t(key('preview.tools.arrow')) },
    { value: 'text', label: t(key('preview.tools.text')) },
  ];

  const handleCanvasKeyDown: JSX.EventHandler<HTMLButtonElement, KeyboardEvent> = (event) => {
    if (isBlocked()) {
      return;
    }
    if (props.session.handleAnnotationKey(event.key, event.shiftKey)) {
      event.preventDefault();
    }
  };

  return (
    <div class="flex flex-col gap-3 p-3 rounded-panel bg-bg-surface border border-solid border-border-subtle">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          ariaLabel={t(key('preview.tools.label'))}
          options={toolOptions}
          value={props.session.tool()}
          disabled={isBlocked()}
          locale={props.locale}
          onChange={(nextTool) => props.session.selectTool(nextTool)}
        />
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            disabled={isBlocked()}
            locale={props.locale}
            onClick={() => props.session.startKeyboardPlacement()}
          >
            {t(key('preview.overlay.keyboardStart'))}
          </Button>
          <Show when={cursorState().active}>
            <Button
              variant="primary"
              locale={props.locale}
              onClick={() => props.session.handleAnnotationKey('Enter', false)}
            >
              {t(key('preview.overlay.keyboardCommit'))}
            </Button>
            <Button
              variant="ghost"
              locale={props.locale}
              onClick={() => props.session.handleAnnotationKey('Escape', false)}
            >
              {t(key('preview.overlay.keyboardCancel'))}
            </Button>
          </Show>
          <Button
            variant="ghost"
            disabled={props.session.shapes().length === 0}
            locale={props.locale}
            onClick={() => props.session.clearShapes()}
          >
            {t(key('preview.overlay.clear'))}
          </Button>
        </div>
      </div>

      <p id={instructionsId} class="m-0 font-ui text-caption text-fg-secondary">
        {t(key('preview.overlay.instructions'))}
      </p>

      <UnstyledButton
        type="button"
        aria-label={t(key('preview.overlay.label'))}
        aria-describedby={instructionsId}
        data-annotation-canvas="true"
        onClick={() => {
          if (!isBlocked() && !cursorState().active) {
            props.session.startKeyboardPlacement();
          }
        }}
        onKeyDown={handleCanvasKeyDown}
        variant="canvas-surface"
      >
        <svg viewBox="0 0 1000 1000" class="w-full bg-bg-canvas" aria-hidden="true">
          <For each={props.session.shapes()}>{(shape) => renderShapeSvg(shape)}</For>
          <Show when={cursorState().active}>
            <rect
              data-keyboard-cursor="true"
              x={toSvgCoord(cursorState().x)}
              y={toSvgCoord(cursorState().y)}
              width={Math.max(10, toSvgCoord(cursorState().width))}
              height={Math.max(10, toSvgCoord(cursorState().height))}
              class="fill-none stroke-accent-solid stroke-icon"
            />
          </Show>
        </svg>
      </UnstyledButton>

      <Input
        label={t(key('preview.note.label'))}
        value={props.session.noteText()}
        placeholder={t(key('preview.note.placeholder'))}
        disabled={isBlocked()}
        locale={props.locale}
        onInput={(val) => props.session.setNoteText(val)}
      />
    </div>
  );
}
