import * as Blockly from "blockly";
import { ensureRejectedValueStyles } from "./styles";

/**
 * Typed values on blocks. A number in a slot is a field that takes numbers
 * only; to put `x + 1` there, a person would have to drag three blocks. Here
 * the number's editor takes any text: a number changes the field as before,
 * anything else is handed on to be read as a value that replaces the block.
 */

/**
 * Hands a typed text on for the value a field's block is. `check` only asks
 * whether the text would be taken (and tells the app when not). Returns
 * `false` when it is not taken.
 */
export type TypedValueTaker = (text: string, check: boolean) => boolean;

/** The parts of Blockly's text editor that a field keeps to itself. */
interface EditedField {
  htmlInput_: HTMLInputElement | null;
  getValueFromEditorText_(text: string): unknown;
  onHtmlInputKeyDown_(event: KeyboardEvent): void;
  onFinishEditing_(value: unknown): void;
  render_(): void;
}

/** A number as a number field takes it. */
export const NUMBER_TEXT = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;

const watched = new WeakSet<Blockly.Field>();

/**
 * Let the number fields of an editable workspace take typed values.
 * `takerFor` says what to do with text typed into a field, or nothing where
 * the field's block is no value in a slot. Fields are prepared when the
 * workspace is pressed, which is before any editor opens, so Blockly's own
 * number blocks take part like the app's. Returns the teardown.
 */
export function watchTypedValues(
  workspace: Blockly.WorkspaceSvg,
  takerFor: (field: Blockly.Field) => TypedValueTaker | undefined,
): () => void {
  const prepare = (): void => {
    for (const block of workspace.getAllBlocks(false)) {
      for (const input of block.inputList) {
        for (const field of input.fieldRow) {
          if (field instanceof Blockly.FieldNumber && !watched.has(field)) takeTypedValues(field, takerFor);
        }
      }
    }
  };
  const host = workspace.getInjectionDiv();
  host.addEventListener("pointerdown", prepare, true);
  return () => host.removeEventListener("pointerdown", prepare, true);
}

function takeTypedValues(field: Blockly.FieldNumber, takerFor: (field: Blockly.Field) => TypedValueTaker | undefined): void {
  watched.add(field);
  const edited = field as unknown as EditedField;
  const fromText = edited.getValueFromEditorText_.bind(field);
  const keyDown = edited.onHtmlInputKeyDown_.bind(field);
  const finish = edited.onFinishEditing_.bind(field);
  const render = edited.render_.bind(field);

  /** What the editor holds while it is no number, and the text that was refused last. */
  let typed: string | undefined;
  let refused: string | undefined;
  const mark = (rejected: boolean): void => {
    const input = edited.htmlInput_;
    if (!input) return;
    input.classList.toggle("morphic-value-rejected", rejected);
    if (rejected) input.setAttribute("aria-invalid", "true");
  };

  edited.getValueFromEditorText_ = (text) => {
    typed = NUMBER_TEXT.test(text.trim()) || text.trim() === "" || !takerFor(field) ? undefined : text;
    refused = undefined;
    mark(false);
    // The editor is as wide as the number; a value needs its own room.
    if (typed !== undefined && edited.htmlInput_) edited.htmlInput_.style.minWidth = `${text.length + 2}ch`;
    return fromText(text);
  };

  // Blockly marks text that is no number as wrong; here it is a value still to be read.
  edited.render_ = () => {
    render();
    if (typed === undefined || !edited.htmlInput_) return;
    edited.htmlInput_.classList.remove("blocklyInvalidInput");
    if (typed !== refused) edited.htmlInput_.removeAttribute("aria-invalid");
  };

  edited.onHtmlInputKeyDown_ = (event) => {
    if (event.key === "Escape") typed = undefined;
    const taker = event.key === "Enter" && typed !== undefined ? takerFor(field) : undefined;
    if (!taker || typed === undefined) {
      keyDown(event);
      return;
    }
    const text = typed;
    event.preventDefault();
    if (text === refused) return;
    if (!taker(text, true)) {
      // Not taken: the text stays in the editor, marked, until it changes or Escape closes it.
      refused = text;
      ensureRejectedValueStyles();
      mark(true);
      return;
    }
    // The editor closes as after any edit; then the value takes the block's place.
    typed = undefined;
    Blockly.WidgetDiv.hide();
    taker(text, false);
  };

  edited.onFinishEditing_ = (value) => {
    finish(value);
    // Closed another way (a press elsewhere) with a value in it: read once
    // the editor is gone. Refused, the number stays as it was.
    const text = typed;
    const taker = text !== undefined && text !== refused ? takerFor(field) : undefined;
    typed = undefined;
    refused = undefined;
    if (taker) setTimeout(() => taker(text!, false), 0);
  };
}
