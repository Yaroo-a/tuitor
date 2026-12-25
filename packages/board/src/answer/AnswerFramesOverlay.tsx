// Functional, neutral HTML overlay positioned over each answer frame from scene geometry.
// Follows zoom/scroll and container resize. Sits above the ink canvas (`z-index: 3`) with
// `pointer-events: none` on the frame body so pen strokes reach Excalidraw in the free area;
// only widget controls and the footer bar opt into `pointer-events: auto`.
//
// Overlay widgets are HTML and are NOT rasterized into `snapshotFrame(id)` PNGs.
import { CONFIDENCE_LEVELS, type AnswerFramePrimitive, type Confidence } from '@tutor/contracts';
import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { BoardController } from '../controller';
import { sceneRectToContainerRect, type ViewportTransform } from './geometry';
import { resolveAnswerFrameLabels, type PartialAnswerFrameLabels } from './labels';
import { NUMBER_RAW_MAX_LENGTH } from './number';
import type { AnswerFrameState, CheckControlsMode, OnCheckCallback } from './state';

export interface AnswerFramesOverlayProps {
  readonly controller: BoardController;
  readonly viewport: ViewportTransform;
  /** Offset between Excalidraw's canvas origin and the `.tutor-board` container origin. */
  readonly offset: { readonly x: number; readonly y: number };
  readonly onCheck?: OnCheckCallback | undefined;
  readonly labels?: PartialAnswerFrameLabels | undefined;
  /** `'frame'` (default) renders confidence + «Перевір» in the footer; `'host'` omits them. */
  readonly checkControls?: CheckControlsMode | undefined;
}

interface AnswerFrameEntry {
  readonly frameId: string;
  readonly primitive: AnswerFramePrimitive;
  readonly state: AnswerFrameState;
  readonly rect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly canSubmit: boolean;
  readonly busy: boolean;
}

const stopPointer = (e: ReactPointerEvent<HTMLElement>) => {
  e.stopPropagation();
};

const stopMouse = (e: ReactMouseEvent<HTMLElement>) => {
  e.stopPropagation();
};

/**
 * Prevent Excalidraw's global single-key shortcuts from firing while interacting with widgets,
 * while letting Tab navigation and Ctrl/Cmd+Enter (host «Перевір» hotkey) propagate.
 */
const handleControlKeyDown = (e: KeyboardEvent<HTMLElement>) => {
  if (e.key === 'Tab') return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') return;
  e.stopPropagation();
};

export function AnswerFramesOverlay({
  controller,
  viewport,
  offset,
  onCheck,
  labels: labelOverrides,
  checkControls = 'frame',
}: AnswerFramesOverlayProps) {
  const labels = useMemo(() => resolveAnswerFrameLabels(labelOverrides), [labelOverrides]);
  const [tick, setTick] = useState(0);
  const showFrameControls = checkControls === 'frame';

  useEffect(() => {
    const rerender = () => setTick((t) => t + 1);
    const unsubscribe = controller.subscribeAnswers(rerender);
    // Changes between the first render and this effect had no listener yet.
    rerender();
    return unsubscribe;
  }, [controller]);

  // `tick` triggers re-reading live state from the controller whenever answers, strokes,
  // pending/in-flight flags, or tutor scene frames change.
  const entries: AnswerFrameEntry[] = useMemo(() => {
    void tick;
    const frames = controller.tryScene()?.frames;
    if (!frames) return [];
    const list: AnswerFrameEntry[] = [];
    for (const el of controller.documentElements()) {
      if (!('answer' in el.primitive)) continue;
      const sceneRect = frames[el.id];
      if (!sceneRect) continue;
      const local = sceneRectToContainerRect(sceneRect, viewport);
      list.push({
        frameId: el.id,
        primitive: el.primitive,
        state: controller.answerState(el.id),
        rect: {
          x: local.x + offset.x,
          y: local.y + offset.y,
          w: local.w,
          h: local.h,
        },
        canSubmit: showFrameControls ? controller.canSubmitAnswer(el.id) : false,
        busy: showFrameControls
          ? controller.isCheckPending() || controller.isCheckInFlight(el.id)
          : false,
      });
    }
    return list;
  }, [controller, viewport, offset, tick, showFrameControls]);

  if (entries.length === 0) return null;

  return (
    <div className="tutor-answer-overlay">
      {entries.map((entry) => {
        const { frameId, primitive, state, rect, canSubmit, busy } = entry;
        const inputId = `tutor-ans-num-${frameId}`;
        const errorId = `tutor-ans-err-${frameId}`;
        const choiceName = `tutor-ans-choice-${frameId}`;
        const confName = `tutor-ans-conf-${frameId}`;
        const isNumberInvalid = primitive.check === 'number' && state.numberStatus === 'invalid';
        const errorMessage =
          state.numberError === 'ambiguous'
            ? labels.numberAmbiguousError
            : labels.numberInvalidError;

        return (
          <section
            key={frameId}
            className="tutor-answer-frame"
            data-answer-frame-id={frameId}
            data-check-type={primitive.check}
            data-check-controls={checkControls}
            aria-label={labels.answerFrameAria}
            onFocus={() => controller.markInteraction(frameId)}
            style={{
              transform: `translate(${rect.x}px, ${rect.y}px)`,
              width: `${rect.w}px`,
              height: `${rect.h}px`,
            }}
          >
            <span className="tutor-answer-frame-label" aria-hidden="true">
              {labels.answerFrameAria}
            </span>
            {primitive.check !== 'freehand' && (
              <div
                className="tutor-answer-widget"
                data-tutor-interactive="true"
                onPointerDown={stopPointer}
                onMouseDown={stopMouse}
                onKeyDown={handleControlKeyDown}
              >
                {primitive.check === 'number' && (
                  <div className="tutor-answer-number">
                    <div className="tutor-answer-number-row">
                      <label htmlFor={inputId} className="tutor-answer-label">
                        {labels.numberInputLabel}
                      </label>
                      <input
                        id={inputId}
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={NUMBER_RAW_MAX_LENGTH}
                        className="tutor-answer-input"
                        placeholder={labels.numberInputPlaceholder}
                        value={state.rawNumber}
                        aria-invalid={isNumberInvalid || undefined}
                        aria-describedby={isNumberInvalid ? errorId : undefined}
                        onChange={(e) => controller.setAnswerRawNumber(frameId, e.target.value)}
                      />
                      {primitive.unit && (
                        <span className="tutor-answer-unit">{primitive.unit}</span>
                      )}
                    </div>
                    {isNumberInvalid && (
                      <div id={errorId} role="alert" className="tutor-answer-error">
                        {errorMessage}
                      </div>
                    )}
                  </div>
                )}

                {primitive.check === 'direction' && (
                  <div
                    role="group"
                    aria-label={labels.directionsGroupLabel}
                    className="tutor-answer-directions"
                  >
                    {primitive.directions.map((dir) => {
                      const selected =
                        state.value?.check === 'direction' && state.value.value === dir;
                      return (
                        <button
                          key={dir}
                          type="button"
                          className="tutor-answer-direction-btn"
                          data-direction={dir}
                          aria-pressed={selected}
                          onClick={() => controller.setAnswerDirection(frameId, dir)}
                        >
                          {labels.directions[dir]}
                        </button>
                      );
                    })}
                  </div>
                )}

                {primitive.check === 'choice' && (
                  <fieldset className="tutor-answer-choices">
                    <legend className="tutor-answer-legend">{labels.choiceGroupLabel}</legend>
                    <div
                      role="radiogroup"
                      aria-label={labels.choiceGroupLabel}
                      className="tutor-answer-choice-list"
                    >
                      {primitive.options.map((opt) => {
                        const selected =
                          state.value?.check === 'choice' && state.value.optionId === opt.id;
                        return (
                          <label key={opt.id} className="tutor-answer-choice-option">
                            <input
                              type="radio"
                              name={choiceName}
                              value={opt.id}
                              checked={selected}
                              onChange={() => controller.setAnswerChoice(frameId, opt.id)}
                            />
                            <span>{opt.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                )}
              </div>
            )}

            <div className="tutor-answer-spacer" aria-hidden="true" />

            {showFrameControls && (
              <div
                className="tutor-answer-footer"
                data-tutor-interactive="true"
                onPointerDown={stopPointer}
                onMouseDown={stopMouse}
                onKeyDown={handleControlKeyDown}
              >
                <div
                  role="radiogroup"
                  aria-label={labels.confidenceGroupLabel}
                  className="tutor-answer-confidence"
                >
                  {CONFIDENCE_LEVELS.map((level: Confidence) => (
                    <label key={level} className="tutor-answer-confidence-option">
                      <input
                        type="radio"
                        name={confName}
                        value={level}
                        checked={state.confidence === level}
                        onChange={() => controller.setAnswerConfidence(frameId, level)}
                      />
                      <span>{labels.confidence[level]}</span>
                    </label>
                  ))}
                </div>
                <button
                  type="button"
                  className="tutor-answer-submit"
                  data-submit-frame-id={frameId}
                  disabled={!canSubmit}
                  aria-busy={busy || undefined}
                  onClick={() => {
                    controller.submitCheck(frameId, onCheck);
                  }}
                >
                  {busy ? labels.checkPending : labels.checkButton}
                </button>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
