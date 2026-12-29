import type { EditorCapabilities } from "./EditorCapabilities";
import type {
  ContentScriptPredictRequestContext,
  PredictResponseContext,
  PredictionInputAction,
} from "@core/domain/messageTypes";
import type {
  LiveGrammarProposal,
  LiveProposalOptions,
} from "@core/domain/grammar/review/liveProposalSelection";
import type { ContentEditableAdapter } from "./ContentEditableAdapter";
import type { SuggestionGrammarCoordinator } from "./SuggestionGrammarCoordinator";
import type { SuggestionPredictionCoordinator } from "./SuggestionPredictionCoordinator";
import type { SuggestionTextEditService } from "./SuggestionTextEditService";

export type PredictionRequest = ContentScriptPredictRequestContext;
export type PredictionResponse = PredictResponseContext;

export interface SuggestionSnapshot {
  beforeCursor: string;
  afterCursor: string;
  cursorOffset: number;
}

export interface EditableContext {
  kind: "text-value" | "contenteditable";
  beforeCursor: string;
  fullText: string;
  selectionStable: boolean;
}

export interface PendingKeyFallback {
  /** Active block observed at keydown; avoids reading the whole editor. */
  scopeElement?: HTMLElement | null;
  timer: ReturnType<typeof setTimeout>;
  observer: MutationObserver | null;
  reconcileScheduled: boolean;
  inputAction: PredictionInputAction;
  expectedBeforeCursor: string | null;
  expectedFullText: string | null;
  typedKey: string | null;
  waitForTextChangeUntilMs: number | null;
}

export interface PostEditFingerprint {
  fullText: string;
  cursorOffset: number;
  selectionCollapsed: boolean;
}

export type SuggestionElement = HTMLElement;

export interface SuggestionManagerOptions {
  loadFieldPreferences?: () => Promise<string[]>;
  rememberField?: (signature: string, label: string) => Promise<void>;
  selectors: string;
  minWordLengthToPredict: number;
  autocomplete: boolean;
  autocompleteOnEnter: boolean;
  autocompleteOnTab: boolean;
  insertSpaceAfterAutocomplete: boolean;
  lang: string;
  selectByDigit: boolean;
  horizontalSuggestions: boolean;
  /** Locale for FluentTyper's own text in the popup (key hints). */
  uiLanguage?: string;
  showSuggestionFooter: boolean;
  inline_suggestion: boolean;
  preferNativeAutocomplete: boolean;
  emojiSuggestions?: boolean;
  /** Resolves a closed ":shortcode:" (e.g. ":joy:") to its emoji via the background worker. */
  resolveEmojiShortcode?: (query: string) => Promise<string | null>;
  enabledGrammarRules: string[];
  /** Review checks offered as proposals while typing; none (or absent) turns proposals off. */
  grammarProposalRules?: string[];
  /** Review detection for those proposals (the background's); absent turns proposals off. */
  findLiveProposals?: (
    beforeCursor: string,
    options: LiveProposalOptions,
    uiLanguage: string,
  ) => Promise<LiveGrammarProposal[]>;
  userDictionaryList: string[];
  getPrediction: (context: PredictionRequest) => void;
  telemetry?: SuggestionTelemetry;
  personalization?: SuggestionPersonalization;
  onShadowRootDiscovered?: (root: ShadowRoot) => void;
}

export interface SuggestionTelemetry {
  recordSuggestionShown(args: { suggestionCount: number; language: string }): void;
  recordSuggestionAccepted(args: {
    triggerText: string;
    insertedText: string;
    language: string;
  }): void;
}

export interface SuggestionPersonalization {
  recordSuggestionAccepted(args: {
    suggestion: string;
    triggerText: string;
    language: string;
    previousWord?: string;
    rejectedTopSuggestion?: string;
  }): string;
  recordSuggestionReverted(eventId: string): void;
}

export interface ExtensionEditSnapshot {
  /** Browser/host history owns this edit; FluentTyper must not intercept undo. */
  nativeUndo?: boolean;
  replaceStart: number;
  originalText: string;
  replacementText: string;
  cursorBefore: number;
  cursorAfter: number;
  postEditFingerprint: PostEditFingerprint;
  awaitingHostInputEcho?: boolean;
  source: "suggestion" | "grammar";
  sourceRuleId?: string;
  personalizationEventId?: string;
  blockScoped?: boolean;
  postEditBlockText?: string | null;
  blockElement?: HTMLElement | null;
}

export interface ManualAutoFixSuppressionSnapshot {
  ruleKey: string;
  replaceStart: number;
  tokenStart: number;
  tokenText: string;
}

export interface SuggestionEntry {
  id: number;
  elem: SuggestionElement;
  inputEventTarget: HTMLInputElement | HTMLTextAreaElement | null;
  menu: HTMLDivElement;
  list: HTMLUListElement;
  requestId: number;
  suggestions: string[];
  selectedIndex: number;
  /** The suggestion the user moved to with an arrow key after the last edit. A later answer keeps it highlighted. */
  chosenSuggestion: string | null;
  menuHeader: string | null;
  latestMentionText: string;
  latestMentionStart: number;
  visibleSuggestionBeforeCursorText: string | null;
  visibleSuggestionFullText: string | null;
  inlineSuggestion: string | null;
  // The typed token the current suggestions were predicted for. A suggestion
  // that replaces rather than extends the token is valid only for this token.
  inlineSuggestionToken: string | null;
  pendingInlineAccept: boolean;
  // The renderer vetoed the current suggestions; Tab must not wait on them.
  inlineRenderRejected: boolean;
  missingTrailingSpace: boolean;
  expectedCursorPos: number;
  expectedCursorPosIsBlockLocal: boolean;
  expectedCursorPosBlockElement: HTMLElement | null;
  expectedCursorPosBlockText: string | null;
  pendingExtensionEdit: ExtensionEditSnapshot | null;
  suppressNextSuggestionInputPrediction: boolean;
  manualAutoFixSuppression: ManualAutoFixSuppressionSnapshot | null;
  isComposing: boolean;
  lastKeydownKey: string | null;
  lastInputAction: PredictionInputAction | null;
  lastBeforeCursorText: string | null;
  hasMultipleBlockDescendants: boolean;
  pendingRequestTimer: ReturnType<typeof setTimeout> | null;
  pendingIdleTimer: ReturnType<typeof setTimeout> | null;
  pendingGrammarPaste: boolean;
  /** A Review fix offered as the popup's last row; applied only when the user picks it. */
  grammarProposal?: LiveGrammarProposal | null;
  /** The proposal row is highlighted: accept keys apply it instead of a suggestion. */
  grammarProposalSelected?: boolean;
  handlers: {
    beforeinput: EventListener;
    input: EventListener;
    keydown: EventListener;
    paste: EventListener;
    focus: EventListener;
    blur: EventListener;
    click: EventListener;
    compositionStart: EventListener;
    compositionEnd: EventListener;
    menuMouseDown: EventListener;
    menuClick: EventListener;
  };
}

export interface SuggestionEntrySessionOptions {
  canInteract: (yielding: boolean) => Pick<EditorCapabilities, "displaySuggestions" | "reason">;
  onPauseChange: (paused: boolean) => void;
  entry: SuggestionEntry;
  editableContextResolver: {
    resolve(elem: SuggestionElement): EditableContext | null;
  };
  clearPendingFallback: () => void;
  hideMenu: () => void;
  clearInlinePresenter: () => void;
  isFocused: () => boolean;
  showSuggestionFooter: boolean;
  inlineSuggestionEnabled: boolean;
  predictionCoordinator: Pick<
    SuggestionPredictionCoordinator,
    "shouldProcessResponse" | "schedule" | "reconcile" | "cancelPending" | "findMentionToken"
  >;
  grammarCoordinator: Pick<
    SuggestionGrammarCoordinator,
    "hasEnabledRules" | "run" | "runVirtualWordBoundary"
  >;
  textEditService: Pick<
    SuggestionTextEditService,
    "applyGrammarEdit" | "syncManualAutoFixSuppression" | "acceptSuggestion" | "wrapSelectedText"
  >;
  contentEditableAdapter: Pick<
    ContentEditableAdapter,
    | "getBlockContext"
    | "getBlockContextBySelection"
    | "isCollapsedSelectionBeforeBlockBoundary"
    | "getPreviousBlockTextBySelection"
    | "getActiveBlockElement"
    | "hasMultipleBlockDescendants"
  >;
  getPendingFallback: () => PendingKeyFallback | undefined;
  /** Review findings to propose for the text before the caret; absent when proposals are off. */
  findGrammarProposals?: (beforeCursor: string) => Promise<LiveGrammarProposal[]>;
  renderMenu: (context: {
    suggestions: string[];
    snippetShortcuts?: Array<string | null>;
    selectedIndex: number;
    menuHeader: string | null;
    mentionText: string;
  }) => void;
  renderInline: () => void;
  recordSuggestionShown: (context: { suggestionCount: number; language: string }) => void;
  recordSuggestionAccepted: (context: {
    triggerText: string;
    insertedText: string;
    language: string;
  }) => void;
  recordPersonalizationAccepted: (context: {
    suggestion: string;
    triggerText: string;
    language: string;
    previousWord?: string;
    rejectedTopSuggestion?: string;
  }) => string;
  recordPersonalizationReverted?: (eventId: string) => void;
  getLang: () => string;
  insertSpaceAfterAutocomplete: boolean;
  enabledGrammarRules?: readonly string[];
  emojiSuggestions?: boolean;
  resolveEmojiShortcode?: (query: string) => Promise<string | null>;
}
