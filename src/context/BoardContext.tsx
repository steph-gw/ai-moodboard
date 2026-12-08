import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useEffect,
  useMemo,
  type ReactNode,
} from 'react';
import type {
  Board,
  BoardImage,
  CanvasElement,
  Comment,
  CommentPin,
  ImageVote,
  Section,
  SectionStatus,
  Slide,
  UserRole,
  ShapeKind,
} from '../types';
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '../types';
import { mockBoard, AI_VISION_BRIEF } from '../data/mockData';
import { defaultImageElement, defaultShapeElement, defaultTextElement } from '../data/slideHelpers';
import {
  findPinInBoard,
  removePinComment,
  updatePinComments,
  markResolved,
  withLivePins,
} from '../utils/commentHelpers';
import { inferSectionIcon } from '../utils/sectionIcons';
import { paletteGroupCells, swatchCaption } from '../components/SwatchView';
import { loadFontsFor } from '../utils/loadFont';
import { useHost } from '../embed/HostProvider';
import { useSlideSaver } from '../embed/useSlideSaver';
import { useExportPdf } from '../embed/useExportPdf';
import type { SlideVersions } from '../embed/boardRepo';

const HISTORY_LIMIT = 60;
/**
 * Put on the clipboard for an element with no text of its own — a shape, an image, a
 * palette. Zero-width, so pasting one into another app leaves nothing visible behind.
 */
/** Which way each arrow key moves a selection, before the step size is applied. */
const NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** How long after the last arrow key a nudge counts as finished. */
const NUDGE_SETTLE = 500;

const CLIPBOARD_MARKER = '\u200b';

/** The same idea for a whole slide, told apart from a single element by its length. */
const SLIDE_CLIPBOARD_MARKER = '\u200b\u200b';

/** Offset a pasted element so it does not land exactly on top of the original. */
const PASTE_OFFSET = 16;

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    document.activeElement?.getAttribute('contenteditable') === 'true'
  );
}

interface BoardContextValue {
  board: Board;
  role: UserRole;
  activeSectionId: string;
  setActiveSectionId: (id: string) => void;
  activeSlideId: string;
  setActiveSlideId: (id: string) => void;
  activeSlide: Slide | null;
  /** The element being edited: the last one picked, or null unless exactly one is selected. */
  selectedElementId: string | null;
  selectedElementIds: readonly string[];
  deleteSelection: () => void;
  moveSelectionBy: (slideId: string, dx: number, dy: number) => void;
  /** Take a copy of a slide, for pasting into another section. */
  copySlide: (slideId: string) => boolean;
  /** Drop the copied slide into the section being looked at now. */
  pasteSlide: () => Promise<void>;
  /** The copied slide's name, or null when nothing is held. */
  copiedSlideName: string | null;
  selectedCommentPinId: string | null;
  selectedCommentPin: CommentPin | null;
  selectElement: (elementId: string | null, additive?: boolean) => void;
  selectElements: (ids: readonly string[]) => void;
  collapseSelectionTo: (elementId: string) => void;
  isSlideSelected: boolean;
  selectSlide: () => void;
  selectCommentPin: (pinId: string | null) => void;
  isPlacingComment: boolean;
  setPlacingComment: (value: boolean) => void;
  placeCommentPin: (x: number, y: number) => void;
  /** Drags a pin to a new spot on its slide. Board coordinates, not screen. */
  moveCommentPin: (pinId: string, x: number, y: number) => void;
  /** Brings a thread on another slide into view and selects its pin. */
  goToPin: (sectionId: string, slideId: string, pinId: string) => void;
  /** Saves the board as a reusable template. Resolves with the template's id. */
  saveAsTemplate: (name: string) => Promise<string | null>;
  /** Replaces this board's contents with a fork of a template. */
  applyTemplate: (templateId: string) => Promise<void>;
  /** Empties the board and leaves one blank slide. Archives rather than deletes. */
  startFromScratch: () => Promise<void>;
  listTemplates: () => Promise<{ id: string; name: string; system: boolean }[]>;
  isCloning: boolean;
  /** The section whose editor should be open, and the way to ask for it. */
  editingSectionId: string | null;
  requestEditSection: (sectionId: string | null) => void;
  voteImage: (imageId: string, vote: ImageVote) => void;
  visionBrief: string;
  updateVisionBrief: (text: string) => void;
  setPalette: (colors: string[]) => void;
  /** Saves a new named palette. Resolves its id, or null if it could not be saved. */
  createPalette: (name: string, colors: string[]) => Promise<string | null>;
  /** Renames a palette or changes its colors. */
  updatePalette: (paletteId: string, patch: { name: string; colors: string[] }) => Promise<boolean>;
  deletePalette: (paletteId: string) => void;
  /** Drops a palette onto the active slide as one grouped row of swatches. */
  placePalette: (paletteId: string) => void;
  /** Breaks a placed palette into loose chips and hex labels. */
  ungroupElement: (elementId: string) => void;
  summarizeVision: () => void;
  isSummarizing: boolean;
  isCommentsOpen: boolean;
  setCommentsOpen: (open: boolean) => void;
  isPresenting: boolean;
  setPresenting: (value: boolean) => void;
  goToNextSlide: () => void;
  goToPrevSlide: () => void;
  /** Resolution is a property of the thread; every comment in it flips together. */
  resolveComment: (pinId: string) => void;
  addComment: (pinId: string, text: string) => void;
  editComment: (pinId: string, commentId: string, text: string) => void;
  reopenComment: (pinId: string) => void;
  deleteComment: (pinId: string, commentId: string) => void;
  currentUserId: string;
  undo: () => void;
  isLoading: boolean;
  exportPdf: () => Promise<void>;
  isExporting: boolean;
  exportTarget: HTMLElement | null;
  isDirty: boolean;
  saveNow: () => Promise<void>;
  saveState: import('../embed/useSlideSaver').SaveState;
  lockedSlideIds: ReadonlySet<string>;
  /** Slides opened back up for editing while their section stays Approved. */
  unlockedSlideIds: ReadonlySet<string>;
  /** False for a client, or when the planner has locked this slide. */
  canEdit: boolean;
  toggleSlideLock: (slideId: string) => void;
  /** Structure — sections, slides, status, vision brief. Same as canWrite. */
  canManage: boolean;
  /** Templates belong to the business, so a client never writes them. */
  canUseTemplates: boolean;
  /** Resolving and reopening comment threads is an admin's alone. */
  isAdmin: boolean;
  /** The host's read/write answer for this viewer, before locks and approval. */
  canWrite: boolean;
  /** Whether this viewer may remove a particular element — clients, only their own. */
  canDeleteElement: (element: CanvasElement) => boolean;
  beginInteraction: () => void;
  endInteraction: () => void;
  canUndo: boolean;
  pinSuggestion: (suggestionId: string) => void;
  refreshSuggestions: () => void;
  activeSectionName: string;
  updateElement: (slideId: string, elementId: string, patch: Partial<CanvasElement>) => void;
  deleteElement: (slideId: string, elementId: string) => void;
  bringToFront: (slideId: string, elementId: string) => void;
  sendToBack: (slideId: string, elementId: string) => void;
  addTextElement: (content?: string) => void;
  /**
   * The text element just added, which should open for typing rather than waiting for a
   * double-click. Null once it has been consumed.
   */
  justAddedTextId: string | null;
  clearJustAddedText: () => void;
  addShapeElement: (shape: ShapeKind) => void;
  setSlideBackground: (slideId: string, background: string | undefined) => void;
  addSection: (name: string, visionBrief: string, icon?: string) => void;
  updateSection: (
    sectionId: string,
    patch: {
      name?: string;
      icon?: string;
      visionBrief?: string;
      status?: SectionStatus;
      approvedDate?: string;
    }
  ) => void;
  deleteSection: (sectionId: string) => void;
  addSlide: () => void;
  deleteSlide: (slideId: string) => void;
  duplicateSlide: (slideId: string) => void;
  showSuggestionsPanel: boolean;
  setShowSuggestionsPanel: (show: boolean) => void;
  getImageById: (imageId: string) => BoardImage | undefined;
  addUploadedImage: (url: string, tags?: string[], id?: string) => void;
  /** Uploads a file to the host's storage and places it on the active slide. */
  uploadAndAddImage: (file: File, tags?: string[]) => Promise<void>;
  isUploading: boolean;
}

const BoardContext = createContext<BoardContextValue | null>(null);

function getActiveSectionSlides(board: Board, sectionId: string): Slide[] {
  return board.sections.find((s) => s.id === sectionId)?.slides ?? [];
}

function updateSlidePins(
  board: Board,
  slideId: string,
  updater: (pins: CommentPin[]) => CommentPin[]
): Board {
  return {
    ...board,
    sections: board.sections.map((section) => ({
      ...section,
      slides: section.slides.map((slide) => {
        if (slide.id !== slideId) return slide;
        return { ...slide, commentPins: updater(slide.commentPins) };
      }),
    })),
  };
}

const EMPTY_BOARD: Board = {
  weddingName: '',
  weddingDate: '',
  visionBrief: '',
  palette: [],
  palettes: [],
  sections: [],
  images: [],
  suggestions: [],
  viewers: [],
};

export function BoardProvider({ children }: { children: ReactNode }) {
  const {
    role,
    readOnly,
    currentUserId,
    currentUserName,
    currentUserInitials,
    currentUserPhotoUrl,
    isAdmin,
    rootEl,
    repo,
    identity,
    onError,
    uploadFile,
    onStateChange,
    onLoaded,
    features,
  } = useHost();
  // With no moodboard to open, run on the seed board so the dev harness and a bare
  // element still show something rather than an empty shell.
  const [board, setBoard] = useState<Board>(repo ? EMPTY_BOARD : mockBoard);
  const [isLoading, setIsLoading] = useState(!!repo);
  const [past, setPast] = useState<Board[]>([]);
  const interactionRef = useRef(false);
  const gestureSnapshotRef = useRef(false);
  const [activeSectionId, setActiveSectionIdState] = useState(() => mockBoard.sections[0]?.id ?? '');
  const [activeSlideId, setActiveSlideId] = useState(() => mockBoard.sections[0]?.slides[0]?.id ?? '');
  /**
   * Everything selected, in the order it was picked.
   *
   * An array rather than a Set because order is what makes "the one being edited" well
   * defined — the last thing clicked is what the drag handles and the text cursor belong
   * to, even when five things are selected.
   */
  const [selectedElementIds, setSelectedElementIds] = useState<string[]>([]);
  // Read by beginInteraction, which is stable and must not re-create on every selection.
  const selectedIdsRef = useRef<readonly string[]>(selectedElementIds);
  selectedIdsRef.current = selectedElementIds;
  // Same reason: the arrow keys read the slide they are on without re-binding the
  // listener every time it changes.
  const activeSlideIdRef = useRef<string | null>(null);
  activeSlideIdRef.current = activeSlideId;
  const [selectedCommentPinId, setSelectedCommentPinId] = useState<string | null>(null);
  /**
   * The slide itself is selected — clicked on, with nothing on it selected.
   *
   * Distinct from "nothing is selected", which is also the state on first load and after a
   * reload. Slide controls appear because someone asked for them, not because they
   * happened not to have clicked anything yet.
   */
  const [isSlideSelected, setSlideSelected] = useState(false);
  const [isPlacingComment, setPlacingComment] = useState(false);
  const [justAddedTextId, setJustAddedTextId] = useState<string | null>(null);
  const [isCommentsOpen, setCommentsOpenState] = useState(false);

  const [isSummarizing, setIsSummarizing] = useState(false);
  const [showSuggestionsPanel, setShowSuggestionsPanel] = useState(false);
  const [isPresenting, setPresenting] = useState(false);

  // boardRef keeps the latest board readable outside a state updater so commit()
  // can snapshot it for undo without running side effects inside setBoard.
  const boardRef = useRef(board);
  boardRef.current = board;

  // What Cmd/Ctrl+X removed, kept so Cmd/Ctrl+V can put it back intact.
  /**
   * What we last put on the clipboard, kept as the real elements.
   *
   * The system clipboard can only carry text, and a shape has no text — so what it
   * carries is a marker, and this is the thing paste actually puts back. Set by both
   * cut and copy, which is why it is a list: cut takes one, copy takes the selection.
   */
  const cutRef = useRef<
    | { kind: 'elements'; elements: CanvasElement[]; clipboardText: string }
    | { kind: 'slide'; slide: Slide; clipboardText: string }
    | null
  >(null);
  /** Mirrors the slide in the clipboard, so the filmstrip can offer to paste it. */
  const [copiedSlideName, setCopiedSlideName] = useState<string | null>(null);
  const lastCutAtRef = useRef(0);
  const lastCopyAtRef = useRef(0);
  /** The timer that closes a run of arrow-key nudges. Null when none is open. */
  const nudgeEndRef = useRef<number | null>(null);

  const versionsRef = useRef<SlideVersions>(new Map());
  /** This viewer's vote row per image, so changing a vote patches rather than duplicates. */
  const voteRowsRef = useRef<Map<string, string>>(new Map());
  const [lockedSlideIds, setLockedSlideIds] = useState<ReadonlySet<string>>(new Set());
  /**
   * Slides a manager has deliberately opened back up while their section stays Approved.
   *
   * Kept in memory rather than written to Bubble on purpose: approval is the record, and
   * this is a working override on top of it. A reload puts the section back to frozen, so
   * an override left behind by someone who wandered off doesn't quietly become the state
   * of the board.
   */
  const [unlockedSlideIds, setUnlockedSlideIds] = useState<ReadonlySet<string>>(new Set());
  const pdf = useExportPdf(onError);

  // Declared before the saver, which closes over it to reload after a conflict.
  const loadBoardRef = useRef<((silent?: boolean, initial?: boolean) => Promise<void>) | null>(null);

  /**
   * Async writes that have already started but whose result isn't on the server yet.
   * A background refresh during one would read a board that is missing the very thing
   * being added, and overwrite it.
   */
  const inFlightWritesRef = useRef(0);

  const saver = useSlideSaver({
    repo,
    boardRef,
    versionsRef,
    onError,
    onConflict: useCallback(() => {
      onError('Someone else edited this slide. Reloading so their changes are not lost.');
      void loadBoardRef.current?.();
    }, [onError]),
  });

  // The saver is a fresh object each render. Reading it through a ref keeps commit(),
  // undo() and loadBoard() stable — otherwise the load effect re-fires every render and
  // the board never finishes loading.
  const saverRef = useRef(saver);
  saverRef.current = saver;

  /**
   * `silent` refreshes in place, without the loading state.
   *
   * The board re-reads itself whenever the tab regains focus, so it is never stale. Showing
   * "Loading moodboard…" for that makes coming back from another tab feel like the board
   * was thrown away and fetched again — when in almost every case nothing has changed and
   * the same board is about to be redrawn. The spinner belongs to the first load only.
   */
  /** Guards the fork so a slow first load can't start it twice. */
  const forkingRef = useRef(false);

  /** When the board last finished loading, so a burst of focus events reloads it once. */
  const lastLoadedAtRef = useRef(0);

  const loadBoard = useCallback(async (silent = false, initial = false) => {
    if (!repo || !identity) return;
    if (!silent) setIsLoading(true);
    try {
      let result = await repo.load(identity, currentUserId);
      // An empty board with a template behind it is forked before anything is shown, so
      // nobody sees the "add your first section" state for a board that is about to have
      // five. Only the first load checks: a board that has already been opened exists, and
      // a refresh that re-asked would read the board twice for nothing.
      if (
        initial &&
        identity.templateMoodboardId &&
        !forkingRef.current &&
        result.board.sections.length === 0
      ) {
        forkingRef.current = true;
        await repo.cloneInto(identity.templateMoodboardId, identity.moodboardId, identity.businessId);
        result = await repo.load(identity, currentUserId);
      }
      const { board: loaded, versions, lockedSlideIds: locked, voteRowIds } = result;
      lastLoadedAtRef.current = Date.now();
      versionsRef.current = versions;
      setLockedSlideIds(locked);
      voteRowsRef.current = voteRowIds;
      boardRef.current = loaded;
      setBoard(loaded);
      setPast([]);
      saverRef.current.adopt(loaded);
      const first = loaded.sections[0];
      setActiveSectionIdState((id) => (loaded.sections.some((s) => s.id === id) ? id : first?.id ?? ''));
      setActiveSlideId((id) =>
        loaded.sections.some((s) => s.slides.some((sl) => sl.id === id)) ? id : first?.slides[0]?.id ?? ''
      );
      // Anything the board already uses has to arrive with it, or stored text renders in
      // a fallback until someone happens to reopen the font menu.
      loadFontsFor(
        loaded.sections.flatMap((section) =>
          section.slides.flatMap((slide) =>
            slide.elements.flatMap((el) => (el.type === 'text' ? [el.fontFamily] : []))
          )
        )
      );
      // A refresh keeps whatever the person had selected; only a first load clears it.
      if (!silent) setSelectedElementIds([]);
      onLoaded?.();
    } catch (err) {
      // A background refresh that fails is not worth interrupting anyone over: the board
      // on screen is still the last thing the server confirmed.
      if (!silent) onError(err instanceof Error ? err.message : 'Could not load the moodboard.');
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [repo, identity, currentUserId, onError, onLoaded]);
  loadBoardRef.current = loadBoard;

  useEffect(() => {
    void loadBoard(false, true);
  }, [loadBoard]);

  // Without a repo the board is seed data, which is ready immediately. Still announce it:
  // a host that hides a loading overlay on board_loaded would otherwise wait forever when
  // the moodboard id binding is momentarily empty.
  const seedAnnouncedRef = useRef(false);
  useEffect(() => {
    if (repo || seedAnnouncedRef.current) return;
    seedAnnouncedRef.current = true;
    onLoaded?.();
  }, [repo, onLoaded]);

  // Mirrors the state Bubble can bind to. Kept in an effect so the host is told once per
  // settled render rather than once per intermediate state during a load.
  useEffect(() => {
    onStateChange?.({
      activeSectionId,
      activeSlideId,
      isDirty: saver.isDirty,
      isSaving: saver.state === 'saving',
      isLoading,
    });
  }, [onStateChange, activeSectionId, activeSlideId, saver.isDirty, saver.state, isLoading]);

  /**
   * Re-reads the board when the tab regains focus, so what's on screen is always current.
   *
   * The workflow is a handoff: the planner does a pass, the client reviews days later. A tab
   * left open across that handoff would otherwise still be showing Monday's board.
   *
   * Unsaved edits are written first rather than skipped. Saving happens at boundaries, so
   * returning to a tab with work still only in the browser is normal — reloading over it
   * would throw that work away, but refusing to reload would leave the board stale. Writing
   * first resolves both, and costs nothing extra: it's the same save the next boundary would
   * have made, just sooner.
   */
  useEffect(() => {
    if (!repo) return;
    let running = false;
    const refresh = async () => {
      if (document.visibilityState !== 'visible' || running) return;
      // An upload holds the window's focus in a native file picker, so picking a file
      // fires this the moment the picker closes — while the upload is still running.
      // Reloading then reads a board without the new image and throws the local one away.
      if (inFlightWritesRef.current > 0) return;
      // Coming back to the tab fires both focus and visibilitychange, and opening the board
      // can fire focus right after its first load. A board read a moment ago is current.
      if (Date.now() - lastLoadedAtRef.current < 2000) return;
      running = true;
      try {
        // Waits for any in-flight save too, so a reload can't land on top of one.
        await saverRef.current.flush();
        await loadBoardRef.current?.(true);
      } finally {
        running = false;
      }
    };
    const onEvent = () => void refresh();
    document.addEventListener('visibilitychange', onEvent);
    window.addEventListener('focus', onEvent);
    return () => {
      document.removeEventListener('visibilitychange', onEvent);
      window.removeEventListener('focus', onEvent);
    };
  }, [repo]);

  /**
   * Wraps a structural change — adding, renaming or removing a section or slide.
   *
   * Unlike canvas edits these are rare and deliberate, so they write immediately rather
   * than waiting for the idle timer. Pending canvas edits are flushed first, or moving away
   * from a slide as part of the change could strand them.
   *
   * Clearing the undo stack is applyStructural's job, not this one's — doing it here would
   * be undone by the local commit that follows.
   */
  const runStructural = useCallback(
    async (write: () => Promise<void>): Promise<boolean> => {
      // The weakest gate any structural change needs. Which of them a client may make, and
      // whether a frozen section blocks it, is decided per operation below — adding a
      // section has nothing to do with whether the section you are looking at is approved.
      if (!canWriteRef.current) return false;
      await saverRef.current.flush();
      try {
        await write();
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Could not save that change.');
        // Local state and the database have diverged; the database wins.
        await loadBoardRef.current?.();
        return false;
      }
      return true;
    },
    [onError]
  );

  /**
   * Applies a structural change to local state without recording it for undo.
   *
   * Undo only rewinds the client. A section or slide that has already been written to
   * Bubble can't be taken back by rewinding local state — you'd see a board that no longer
   * matches the database, and the next reload would silently undo your undo. So these
   * changes don't enter the history, and they clear what's behind them: undo can never
   * cross one.
   *
   * `commit()` can't do this itself — it runs after the write, so clearing the stack inside
   * runStructural just gets a fresh entry pushed on top a moment later.
   */
  const applyStructural = useCallback(
    (updater: (prev: Board) => Board) => {
      if (!canWriteRef.current) return;
      const prev = boardRef.current;
      const next = updater(prev);
      if (next === prev) return;
      boardRef.current = next;
      setBoard(next);
      // Only when there's a database to diverge from; in seed mode undo stays useful.
      if (repo) setPast([]);
      saverRef.current.noteChange();
    },
    [repo]
  );

  /**
   * Applies a change that isn't a board edit — a comment, a pin, a vote — to local state.
   *
   * Comments are written the moment they are made, so they must not enter the undo stack:
   * rewinding local state can't take back a row that is already in Bubble, and the next
   * reload would silently undo the undo. Undo carries the live pins forward instead, which
   * keeps the two independent — see `withLivePins`. Unlike a board edit this doesn't mark
   * the slide dirty either: comments live in their own rows, not in the slide's elements.
   */
  /**
   * Palettes are rows of their own, like comments: creating one is not an edit to any
   * slide. Routing them through applyStructural marked the board dirty and reset undo for
   * a change no slide contained — and the save that followed could land on a read that
   * predated the new row, which is why a new palette needed a reload to appear.
   */
  const applyPalettes = useCallback((updater: (prev: Board) => Board) => {
    const prev = boardRef.current;
    const next = updater(prev);
    if (next === prev) return;
    boardRef.current = next;
    setBoard(next);
  }, []);

  const applyComments = useCallback((updater: (prev: Board) => Board) => {
    const prev = boardRef.current;
    const next = updater(prev);
    if (next === prev) return;
    boardRef.current = next;
    setBoard(next);
  }, []);

  /**
   * Writes first, then updates the screen with what the database actually returned.
   *
   * The alternative — draw it immediately and reconcile the id afterwards — buys a few
   * hundred milliseconds and pays for it with a whole class of bug where a comment or vote
   * is changed again before it has a real id. Both are deliberate, one-at-a-time actions,
   * so the wait lands where a person already expects one.
   */
  const writeThrough = useCallback(
    async <T,>(write: () => Promise<T>, apply: (result: T) => void, failure: string) => {
      try {
        apply(await write());
      } catch (err) {
        onError(err instanceof Error ? err.message : failure);
        // Local state and the database have diverged; the database wins.
        await loadBoardRef.current?.();
      }
    },
    [onError]
  );

  /**
   * Three permissions, because three different things can stop an edit.
   *
   * `canWrite` is the host's answer: the moodboard tab is read/write for this person. It
   * comes in as `readOnly`, inverted, so an admin is simply someone the host never marks
   * read-only. Without it the board is a viewer — comments and votes still work, because
   * that is how a client takes part.
   *
   * `canManage` is `canWrite`. A client with edit access gets the same controls as anyone
   * else with it — approving, renaming, deleting a slide, the brief. Access is the answer
   * to who may change the board; the role was a second answer to the same question.
   *
   * Templates are the one exception, in `canUseTemplates`: they belong to the planner's
   * business and are offered on every board it owns, so they are not this client's to
   * write. Deleting someone else's element is the other, in deleteElements.
   *
   * `canEdit` is `canWrite`. It used to be less: a lock or an approved section froze the
   * slide for everyone, write access included. That is gone behind the `slideLocking` flag
   * — access to the moodboard tab decides who edits, and a second per-slide gate on top of
   * it was one mechanism too many. Approved is now a statement about the work rather than
   * a barrier in front of it.
   *
   * Deleting an element has one more rule on top, in deleteElements: a client may remove
   * what they added and nothing else.
   */
  const canWrite = !readOnly;
  const isClient = role === 'client';
  const canManage = canWrite;
  const canUseTemplates = canWrite && !isClient;
  const activeSectionStatus = board.sections.find((s) => s.id === activeSectionId)?.status;
  const isSlideFrozen =
    features.slideLocking &&
    (lockedSlideIds.has(activeSlideId) || activeSectionStatus === 'approved') &&
    !unlockedSlideIds.has(activeSlideId);
  const canEdit = canWrite && !isSlideFrozen;
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const canManageRef = useRef(canManage);
  canManageRef.current = canManage;
  const canWriteRef = useRef(canWrite);
  canWriteRef.current = canWrite;
  const isClientRef = useRef(isClient);
  isClientRef.current = isClient;
  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;
  const lockedSlideIdsRef = useRef(lockedSlideIds);
  lockedSlideIdsRef.current = lockedSlideIds;
  const unlockedSlideIdsRef = useRef(unlockedSlideIds);
  unlockedSlideIdsRef.current = unlockedSlideIds;

  const commit = useCallback((updater: (prev: Board) => Board) => {
    // Every board mutation funnels through here, applyStructural or runStructural. Gating
    // the three of them beats gating twenty callers, because a mutation added later can't
    // forget to ask.
    if (!canEditRef.current) return;
    const prev = boardRef.current;
    const next = updater(prev);
    if (next === prev) return;
    boardRef.current = next;
    // A drag calls this on every pointermove. Snapshot once per gesture, or a single
    // drag fills the whole 60-deep history and undo becomes useless — and, once saving
    // is wired, every frame would queue a write.
    if (!interactionRef.current || !gestureSnapshotRef.current) {
      setPast((stack) => [...stack, prev].slice(-HISTORY_LIMIT));
      if (interactionRef.current) gestureSnapshotRef.current = true;
    }
    setBoard(next);
    // Works out for itself which slides changed, so no mutation has to declare it.
    saverRef.current.noteChange();
  }, []);

  /** Marks the start of a pointer gesture: everything until endInteraction is one undo step. */
  /** Where each selected element stood when the current gesture began. */
  const moveOriginRef = useRef<Map<string, { x: number; y: number; width: number; height: number }>>(
    new Map()
  );

  const beginInteraction = useCallback(() => {
    interactionRef.current = true;
    gestureSnapshotRef.current = false;
    // Snapshot now: a group move is applied as a delta from these, so reading live
    // positions each frame would compound the movement instead of tracking the pointer.
    const origins = new Map<string, { x: number; y: number; width: number; height: number }>();
    const selected = new Set(selectedIdsRef.current);
    for (const section of boardRef.current.sections) {
      for (const slide of section.slides) {
        for (const el of slide.elements) {
          if (selected.has(el.id)) {
            origins.set(el.id, { x: el.x, y: el.y, width: el.width, height: el.height });
          }
        }
      }
    }
    moveOriginRef.current = origins;
  }, []);

  /**
   * Moves everything selected by one pointer delta.
   *
   * The whole group is clamped as a unit — the offset is trimmed so no member crosses an
   * edge, rather than each element stopping on its own. Otherwise dragging a group into a
   * corner squashes it, as the ones that hit the wall first pile up against the ones still
   * moving, and nothing puts them back.
   */
  const moveSelectionBy = useCallback(
    (slideId: string, dx: number, dy: number) => {
      const origins = moveOriginRef.current;
      if (origins.size < 2) return;

      let minX = Infinity;
      let minY = Infinity;
      let maxRight = -Infinity;
      let maxBottom = -Infinity;
      for (const o of origins.values()) {
        minX = Math.min(minX, o.x);
        minY = Math.min(minY, o.y);
        maxRight = Math.max(maxRight, o.x + o.width);
        maxBottom = Math.max(maxBottom, o.y + o.height);
      }
      const clampedDx = Math.max(-minX, Math.min(dx, SLIDE_WIDTH - maxRight));
      const clampedDy = Math.max(-minY, Math.min(dy, SLIDE_HEIGHT - maxBottom));

      commit((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => ({
          ...section,
          slides: section.slides.map((slide) => {
            if (slide.id !== slideId) return slide;
            return {
              ...slide,
              elements: slide.elements.map((el) => {
                const origin = origins.get(el.id);
                if (!origin) return el;
                return { ...el, x: origin.x + clampedDx, y: origin.y + clampedDy };
              }),
            };
          }),
        })),
      }));
    },
    [commit]
  );

  /**
   * Moves everything selected by a fixed step, for the arrow keys.
   *
   * Separate from moveSelectionBy, which tracks a pointer from where the gesture began:
   * this one steps from wherever things are now, so holding an arrow walks the selection
   * along rather than re-applying one offset. The group is clamped as a unit for the same
   * reason a drag is — the offset is trimmed so no member crosses an edge, instead of the
   * ones that reach the wall piling up against the ones still moving.
   */
  const nudgeSelection = useCallback(
    (dx: number, dy: number) => {
      if (!canEditRef.current) return;
      const slideId = activeSlideIdRef.current;
      if (!slideId) return;
      const selected = new Set(selectedIdsRef.current);
      if (!selected.size) return;
      const onSlide = (boardRef.current.sections
        .flatMap((section) => section.slides)
        .find((slide) => slide.id === slideId)?.elements ?? []
      ).filter((el) => selected.has(el.id));
      if (!onSlide.length) return;

      let minX = Infinity;
      let minY = Infinity;
      let maxRight = -Infinity;
      let maxBottom = -Infinity;
      for (const el of onSlide) {
        minX = Math.min(minX, el.x);
        minY = Math.min(minY, el.y);
        maxRight = Math.max(maxRight, el.x + el.width);
        maxBottom = Math.max(maxBottom, el.y + el.height);
      }
      const stepX = Math.max(-minX, Math.min(dx, SLIDE_WIDTH - maxRight));
      const stepY = Math.max(-minY, Math.min(dy, SLIDE_HEIGHT - maxBottom));
      if (!stepX && !stepY) return;

      commit((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => ({
          ...section,
          slides: section.slides.map((slide) =>
            slide.id === slideId
              ? {
                  ...slide,
                  elements: slide.elements.map((el) =>
                    selected.has(el.id) ? { ...el, x: el.x + stepX, y: el.y + stepY } : el
                  ),
                }
              : slide
          ),
        })),
      }));
    },
    [commit]
  );

  const endInteraction = useCallback(() => {
    interactionRef.current = false;
    gestureSnapshotRef.current = false;
  }, []);

  const undo = useCallback(() => {
    setPast((stack) => {
      if (stack.length === 0) return stack;
      // Undo rewinds the canvas, not the conversation. Comments are written the moment
      // they're made, so a snapshot from before one was posted must not take it off the
      // screen — it would still be in Bubble, and reappear on the next load.
      const restored = withLivePins(stack[stack.length - 1], boardRef.current);
      boardRef.current = restored;
      setBoard(restored);
      saverRef.current.noteChange();
      return stack.slice(0, -1);
    });
  }, []);

  /**
   * The element the single-element controls act on: the last one picked.
   *
   * Null while several are selected, so nothing that only makes sense for one thing —
   * the text cursor, the rotate handle — appears for a group.
   */
  const selectedElementId = selectedElementIds.length === 1 ? selectedElementIds[0] : null;

  const activeSection = board.sections.find((s) => s.id === activeSectionId);
  const activeSlide = activeSection?.slides.find((s) => s.id === activeSlideId) ?? null;
  const activeSectionName = activeSection?.name ?? '';
  // The section's own, with no fall back to the moodboard's. Falling back made every
  // section that had not been given a brief show the board's one, so five sections read as
  // five copies of the same paragraph — and editing any of them wrote that paragraph into
  // that section, which is not what it looked like was happening. The board-level brief is
  // still stored; it is simply not a section's brief.
  const visionBrief = activeSection?.visionBrief ?? '';

  const selectedCommentPin = useMemo(() => {
    if (!selectedCommentPinId) return null;
    return findPinInBoard(board.sections, selectedCommentPinId)?.pin ?? null;
  }, [board.sections, selectedCommentPinId]);

  const getImageById = useCallback(
    (imageId: string) => board.images.find((img) => img.id === imageId),
    [board.images]
  );

  const setActiveSectionId = useCallback((id: string) => {
    // Leaving a section is a natural boundary — write now rather than waiting out the idle
    // timer, so navigating away can never strand an edit.
    void saverRef.current.flush();
    setActiveSectionIdState(id);
    const slides = getActiveSectionSlides(board, id);
    if (slides.length > 0) {
      setActiveSlideId(slides[0].id);
      const firstImageEl = slides[0].elements.find((el) => el.type === 'image');
      if (firstImageEl && firstImageEl.type === 'image') {
        setSelectedElementIds([firstImageEl.id]);
      } else {
        setSelectedElementIds([]);
      }
    }
    setSelectedCommentPinId(null);
    setPlacingComment(false);
  }, [board]);

  /**
   * Selects one element, or adds and removes it from the selection with Cmd/Ctrl held.
   *
   * Toggling on re-click is what makes an additive click undoable without a modifier of
   * its own — the same gesture that added the fifth element takes it back out.
   */
  const selectElement = useCallback((elementId: string | null, additive = false) => {
    if (!elementId) {
      setSelectedElementIds([]);
      return;
    }
    setSlideSelected(false);
    setSelectedElementIds((prev) => {
      if (additive) {
        return prev.includes(elementId)
          ? prev.filter((id) => id !== elementId)
          : [...prev, elementId];
      }
      // Pressing something already in the selection keeps the group, because that press is
      // usually the start of dragging all of it. Collapsing to one happens on release, if
      // the press turned out to be a click — see collapseSelectionTo.
      if (prev.includes(elementId)) return prev;
      return prev.length === 1 && prev[0] === elementId ? prev : [elementId];
    });
  }, []);

  /** A click that did not become a drag: reduce a group to the one that was clicked. */
  const collapseSelectionTo = useCallback((elementId: string) => {
    setSelectedElementIds((prev) =>
      prev.length > 1 && prev.includes(elementId) ? [elementId] : prev
    );
  }, []);

  /** Replaces the selection outright — used by the marquee, which decides it wholesale. */
  const selectElements = useCallback((ids: readonly string[]) => {
    setSelectedElementIds([...ids]);
    if (ids.length) setSlideSelected(false);
  }, []);

  const selectSlide = useCallback(() => {
    setSelectedElementIds([]);
    setSelectedCommentPinId(null);
    setSlideSelected(true);
  }, []);

  // Only one right-hand drawer at a time: opening one closes the other.
  const selectCommentPinExclusive = useCallback((pinId: string | null) => {
    // Dropping a pin and then thinking better of it should leave nothing behind. The
    // thread row is only written with the first comment, so an abandoned pin is purely
    // local — but left on the slide it is a marker that opens an empty drawer forever.
    setSelectedCommentPinId((previous) => {
      if (previous && previous !== pinId) {
        const found = findPinInBoard(boardRef.current.sections, previous);
        if (found && found.pin.comments.length === 0) {
          applyComments((prev) =>
            updateSlidePins(prev, found.slideId, (pins) =>
              pins.filter((pin) => pin.id !== previous)
            )
          );
        }
      }
      return pinId;
    });
    if (pinId) setSlideSelected(false);
    if (pinId) {
      setCommentsOpenState(true);
      setPlacingComment(false);
      setShowSuggestionsPanel(false);
    }
  }, []);

  const setCommentsOpen = useCallback((open: boolean) => {
    setCommentsOpenState(open);
    if (open) setShowSuggestionsPanel(false);
    else setSelectedCommentPinId(null);
  }, []);

  const showSuggestionsPanelExclusive = useCallback((show: boolean) => {
    setShowSuggestionsPanel(show);
    if (show) {
      setSelectedCommentPinId(null);
      setCommentsOpenState(false);
    }
  }, []);

  const placeCommentPin = useCallback(
    (x: number, y: number) => {
      if (!activeSlideId) return;
      const pinId = `pin-${Date.now()}`;
      const newPin: CommentPin = {
        id: pinId,
        x,
        y,
        createdAt: new Date().toISOString(),
        comments: [],
      };

      // Local only: the thread row is written with the first comment, not on pin-drop.
      applyComments((prev) =>
        updateSlidePins(prev, activeSlideId, (pins) => [...pins, newPin])
      );
      setSelectedCommentPinId(pinId);
      setPlacingComment(false);
    },
    [activeSlideId, applyComments]
  );

  const moveCommentPin = useCallback(
    (pinId: string, x: number, y: number) => {
      const found = findPinInBoard(boardRef.current.sections, pinId);
      if (!found) return;
      const clampedX = Math.min(Math.max(x, 0), SLIDE_WIDTH);
      const clampedY = Math.min(Math.max(y, 0), SLIDE_HEIGHT);

      applyComments((prev) =>
        updateSlidePins(prev, found.slideId, (pins) =>
          pins.map((pin) => (pin.id === pinId ? { ...pin, x: clampedX, y: clampedY } : pin))
        )
      );

      // A pin with no comments has no thread row yet — placeCommentPin leaves that until
      // the first comment — so there is nothing to patch and the local move is the move.
      if (!repo || found.pin.comments.length === 0) return;
      void repo.moveThread(pinId, clampedX, clampedY).catch(() => {
        onError('Could not move that comment pin.');
      });
    },
    [applyComments, repo, onError]
  );

  // Selecting the slide is about the slide you are looking at. Leaving it — for another
  // slide, or another section — ends that, or the background control stays on screen
  // claiming to act on something you are no longer pointing at.
  useEffect(() => {
    setSlideSelected(false);
  }, [activeSlideId, activeSectionId]);

  const goToPin = useCallback(
    (sectionId: string, slideId: string, pinId: string) => {
      setActiveSectionIdState(sectionId);
      setActiveSlideId(slideId);
      setSelectedCommentPinId(pinId);
    },
    []
  );

  const [isCloning, setIsCloning] = useState(false);

  const saveAsTemplate = useCallback(
    async (name: string) => {
      if (!repo || !identity) return null;
      setIsCloning(true);
      try {
        const templateId = await repo.createTemplate(
          name.trim() || 'Untitled template',
          identity.businessId ?? ''
        );
        await repo.cloneInto(identity.moodboardId, templateId, identity.businessId);
        return templateId;
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Could not save that template.');
        return null;
      } finally {
        setIsCloning(false);
      }
    },
    [repo, identity, onError]
  );

  const applyTemplate = useCallback(
    async (templateId: string) => {
      if (!repo || !identity) return;
      setIsCloning(true);
      try {
        // Anything still only in the browser is written first. The board is about to be
        // rebuilt from the server, so unflushed edits would simply disappear — and the
        // sections they belong to are archived, not deleted, so a flushed edit is
        // recoverable where a lost one is not.
        await saverRef.current.flush();
        await repo.replaceWithTemplate(templateId, identity.moodboardId, identity.businessId);
        await loadBoardRef.current?.();
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Could not apply that template.');
      } finally {
        setIsCloning(false);
      }
    },
    [repo, identity, onError]
  );

  /**
   * Empties the board and leaves one blank slide to start on.
   *
   * The same shape as applying a template, minus the template: flush first so nothing
   * unsaved is lost, archive rather than delete so the old board is recoverable, then
   * reload. A board with no sections at all renders the "add your first section" state,
   * which is a worse place to land than an empty canvas.
   */
  const startFromScratch = useCallback(async () => {
    if (!repo || !identity) return;
    setIsCloning(true);
    try {
      await saverRef.current.flush();
      await repo.clearBoard(identity.moodboardId);
      const sectionId = await repo.createSection(identity.moodboardId, 'Section 1', 'flower', 0);
      await repo.createSlide(sectionId, 'Slide 1', 0);
      await loadBoardRef.current?.();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not clear the board.');
    } finally {
      setIsCloning(false);
    }
  }, [repo, identity, onError]);

  const listTemplates = useCallback(
    () => (repo ? repo.listTemplates(identity?.businessId ?? '') : Promise.resolve([])),
    [repo, identity]
  );

  const [editingSectionId, setEditingSectionId] = useState<string | null>(null);
  const requestEditSection = useCallback((sectionId: string | null) => {
    setEditingSectionId(sectionId);
  }, []);

  /**
   * Voting is not a board edit. A client is read-only over the canvas and still votes —
   * that is what they are there to do — so this goes around `commit` rather than through it.
   */
  const voteImage = useCallback(
    (imageId: string, vote: ImageVote) => {
      const current = boardRef.current.images.find((img) => img.id === imageId)?.clientVote;
      // Clicking the active vote again clears it.
      const next = current === vote ? undefined : vote;

      const apply = () =>
        applyComments((prev) => ({
          ...prev,
          images: prev.images.map((img) =>
            img.id === imageId ? { ...img, clientVote: next } : img
          ),
        }));

      if (!repo) {
        apply();
        return;
      }

      const existing = voteRowsRef.current.get(imageId);
      void writeThrough(
        async () => {
          if (!next) {
            if (existing) await repo.clearVote(existing);
            return undefined;
          }
          if (existing) {
            await repo.changeVote(existing, next);
            return existing;
          }
          return repo.castVote(imageId, next);
        },
        (rowId) => {
          if (rowId) voteRowsRef.current.set(imageId, rowId);
          else voteRowsRef.current.delete(imageId);
          apply();
        },
        'Could not record that vote.'
      );
    },
    [repo, applyComments, writeThrough]
  );

  const updateElement = useCallback(
    (slideId: string, elementId: string, patch: Partial<CanvasElement>) => {
      commit((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => ({
          ...section,
          slides: section.slides.map((slide) => {
            if (slide.id !== slideId) return slide;
            return {
              ...slide,
              elements: slide.elements.map((el) =>
                el.id === elementId ? ({ ...el, ...patch } as CanvasElement) : el
              ),
            };
          }),
        })),
      }));
    },
    [commit]
  );

  /**
   * Removes elements from a slide in one step.
   *
   * Takes a list rather than one id so deleting a selection is a single commit — looping a
   * single delete would push an undo entry per element, and undoing a group deletion would
   * bring them back one at a time.
   */
  const deleteElements = useCallback((slideId: string, elementIds: readonly string[]) => {
    if (!elementIds.length) return;
    const onSlide = boardRef.current.sections
      .flatMap((s) => s.slides)
      .find((s) => s.id === slideId)
      ?.elements ?? [];
    // A client deletes what they added and nothing else. Filtering here rather than at the
    // call sites covers every route at once — the toolbar, the context menu, the Delete
    // key — and lets a mixed selection still remove the part that is theirs.
    const asked = new Set(elementIds);
    const mine = onSlide.filter(
      (el) => asked.has(el.id) && (!isClientRef.current || el.createdBy === currentUserId)
    );
    if (!mine.length) return;
    const doomed = new Set(mine.map((el) => el.id));
    const removed = mine;

    commit((prev) => ({
      ...prev,
      sections: prev.sections.map((section) => ({
        ...section,
        slides: section.slides.map((slide) => {
          if (slide.id !== slideId) return slide;
          return {
            ...slide,
            elements: slide.elements.filter((el) => !doomed.has(el.id)),
          };
        }),
      })),
    }));
    setSelectedElementIds([]);

    // Mark the image unused once nothing places it any more. The file itself is never
    // deleted — undo reaches back 60 steps, and it would resurrect an element pointing at
    // something that no longer exists.
    for (const gone of removed) {
      if (!repo || gone.type !== 'image') continue;
      const stillPlaced = boardRef.current.sections
        .flatMap((s) => s.slides)
        .flatMap((s) => s.elements)
        .some((el) => el.type === 'image' && el.imageId === gone.imageId);
      if (!stillPlaced) {
        void repo.retireImage(gone.imageId).catch(() => {
          // Cosmetic bookkeeping — a board that shows a removed image in its library is
          // not worth interrupting the user for.
        });
      }
    }
  }, [commit, repo, currentUserId]);

  const deleteElement = useCallback(
    (slideId: string, elementId: string) => deleteElements(slideId, [elementId]),
    [deleteElements]
  );

  /**
   * Whether this viewer may remove a given element, so the UI can leave the option out
   * rather than offer a Delete that quietly does nothing.
   */
  const canDeleteElement = useCallback(
    (element: CanvasElement) => canEdit && (!isClient || element.createdBy === currentUserId),
    [canEdit, isClient, currentUserId]
  );
  const canDeleteElementRef = useRef(canDeleteElement);
  canDeleteElementRef.current = canDeleteElement;

  const restack = useCallback(
    (slideId: string, elementId: string, edge: 'front' | 'back') => {
      commit((prev) => {
        // Rebuilding the section tree unconditionally would defeat commit's identity
        // check — every click would look like an edit and cost an undo entry, even
        // when the element is already at that edge. So decide first, build second.
        let changed = false;
        const sections = prev.sections.map((section) => {
          const idx = section.slides.findIndex((s) => s.id === slideId);
          if (idx === -1) return section;

          const slide = section.slides[idx];
          const current = slide.elements.find((el) => el.id === elementId);
          if (!current) return section;

          const zs = slide.elements.map((el) => el.zIndex);
          const extreme = edge === 'front' ? Math.max(...zs) : Math.min(...zs);
          // Already alone at that edge: nothing to do.
          if (current.zIndex === extreme && zs.filter((z) => z === extreme).length === 1) {
            return section;
          }

          const target = edge === 'front' ? Math.max(...zs, 0) + 1 : Math.min(...zs, 0) - 1;
          const slides = [...section.slides];
          slides[idx] = {
            ...slide,
            elements: slide.elements.map((el) =>
              el.id === elementId ? { ...el, zIndex: target } : el
            ),
          };
          changed = true;
          return { ...section, slides };
        });

        return changed ? { ...prev, sections } : prev;
      });
    },
    [commit]
  );

  const bringToFront = useCallback(
    (slideId: string, elementId: string) => restack(slideId, elementId, 'front'),
    [restack]
  );

  const sendToBack = useCallback(
    (slideId: string, elementId: string) => restack(slideId, elementId, 'back'),
    [restack]
  );

  const addTextElement = useCallback((content?: string) => {
    if (!activeSlide) return;
    const el = defaultTextElement();
    el.createdBy = currentUserId;
    if (content) el.content = content;
    const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
    el.zIndex = maxZ + 1;

    commit((prev) => ({
      ...prev,
      sections: prev.sections.map((section) => {
        if (section.id !== activeSectionId) return section;
        return {
          ...section,
          slides: section.slides.map((slide) => {
            if (slide.id !== activeSlideId) return slide;
            return { ...slide, elements: [...slide.elements, el] };
          }),
        };
      }),
    }));
    setSelectedElementIds([el.id]);
    setJustAddedTextId(el.id);
  }, [activeSlide, activeSectionId, activeSlideId, commit, currentUserId]);

  const setSlideBackground = useCallback(
    (slideId: string, background: string | undefined) => {
      commit((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => ({
          ...section,
          slides: section.slides.map((slide) =>
            slide.id === slideId ? { ...slide, background } : slide
          ),
        })),
      }));
    },
    [commit]
  );

  const addShapeElement = useCallback(
    (shape: ShapeKind) => {
      if (!activeSlide) return;
      const el = defaultShapeElement(shape);
      el.createdBy = currentUserId;
      el.zIndex = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0) + 1;

      commit((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => {
          if (section.id !== activeSectionId) return section;
          return {
            ...section,
            slides: section.slides.map((slide) =>
              slide.id === activeSlideId
                ? { ...slide, elements: [...slide.elements, el] }
                : slide
            ),
          };
        }),
      }));
      setSelectedElementIds([el.id]);
    },
    [activeSlide, activeSectionId, activeSlideId, commit, currentUserId]
  );

  const addSection = useCallback(
    async (name: string, brief: string, icon?: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const resolvedIcon = icon ?? inferSectionIcon(trimmed);
      let newId = `section-${Date.now()}`;
      let firstSlideId = `slide-${newId}-1`;

      if (repo && identity) {
        // Bubble mints the ids, so this has to round-trip before the section can be shown —
        // inventing a local id and swapping it later would leave every reference to fix up.
        const ok = await runStructural(async () => {
          const order = boardRef.current.sections.length;
          newId = await repo.createSection(identity.moodboardId, trimmed, resolvedIcon, order);
          if (brief.trim()) await repo.updateSection(newId, { visionBrief: brief.trim() });
          firstSlideId = await repo.createSlide(newId, 'Slide 1', 0);
        });
        // A failed create already triggered a reload; don't also add a phantom section.
        if (!ok) return;
      }

      const newSection: Section = {
        id: newId,
        name: trimmed,
        icon: resolvedIcon,
        status: 'none',
        visionBrief: brief.trim() || undefined,
        imageCount: 0,
        slides: [
          {
            id: firstSlideId,
            sectionId: newId,
            name: 'Slide 1',
            elements: [],
            commentPins: [],
          },
        ],
      };
      applyStructural((prev) => ({ ...prev, sections: [...prev.sections, newSection] }));
      setActiveSectionIdState(newId);
      setActiveSlideId(firstSlideId);
      setSelectedElementIds([]);
      setSelectedCommentPinId(null);
      setSlideSelected(false);
      setPlacingComment(false);
    },
    [applyStructural, repo, identity, runStructural]
  );

  const updateSection = useCallback(
    (
      sectionId: string,
      patch: {
        name?: string;
        icon?: string;
        visionBrief?: string;
        status?: SectionStatus;
        approvedDate?: string;
      }
    ) => {
      // Renaming a section, approving it, rewriting its brief — all decisions about
      // somebody's else work, so they stay with the planner side even when a client has
      // write access.
      if (!canManageRef.current) return;

      // Changing the status is a fresh decision, so any "unlocked while approved" override
      // on this section's slides stops here. Without this, re-approving a section someone
      // had opened up would leave it editable and still say Approved.
      if (patch.status !== undefined && unlockedSlideIdsRef.current.size > 0) {
        const ids = new Set(
          boardRef.current.sections.find((s) => s.id === sectionId)?.slides.map((sl) => sl.id) ?? []
        );
        const next = new Set([...unlockedSlideIdsRef.current].filter((id) => !ids.has(id)));
        if (next.size !== unlockedSlideIdsRef.current.size) setUnlockedSlideIds(next);
      }

      applyStructural((prev) => ({
        ...prev,
        sections: prev.sections.map((section) =>
          section.id === sectionId
            ? {
                ...section,
                ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
                ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
                ...(patch.visionBrief !== undefined
                  ? { visionBrief: patch.visionBrief.trim() || undefined }
                  : {}),
                ...(patch.status !== undefined ? { status: patch.status } : {}),
                ...(patch.approvedDate !== undefined
                  ? { approvedDate: patch.approvedDate }
                  : {}),
              }
            : section
        ),
      }));

      // Optimistic: these are single-field edits, and showing a rename instantly matters
      // more than the small chance the write fails (which reloads and puts it right).
      if (repo) {
        void runStructural(() =>
          repo.updateSection(sectionId, {
            ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
            ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
            ...(patch.visionBrief !== undefined ? { visionBrief: patch.visionBrief.trim() } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.approvedDate !== undefined ? { approvedDate: patch.approvedDate } : {}),
          })
        );
      }
    },
    [applyStructural, repo, runStructural]
  );

  const deleteSection = useCallback(
    (sectionId: string) => {
      if (!canManageRef.current) return;
      const remaining = boardRef.current.sections.filter((s) => s.id !== sectionId);
      if (remaining.length === 0) return;
      applyStructural((prev) => ({
        ...prev,
        sections: prev.sections.filter((s) => s.id !== sectionId),
        images: prev.images.filter((img) => img.sectionId !== sectionId),
      }));
      // Archived, not deleted — its slides and their comments stay recoverable.
      if (repo) void runStructural(() => repo.archiveSection(sectionId));
      if (activeSectionId === sectionId) {
        const next = remaining[0];
        setActiveSectionIdState(next.id);
        setActiveSlideId(next.slides[0]?.id ?? '');
        setSelectedElementIds([]);
        setSelectedCommentPinId(null);
        setPlacingComment(false);
      }
    },
    [activeSectionId, applyStructural, repo, runStructural]
  );

  const addSlide = useCallback(async () => {
    // canEdit, not canWrite: a slide added to an approved section changes what was
    // approved, so approval has to stop it the same way it stops the canvas.
    if (!canEditRef.current) return;
    let newId = `slide-${activeSectionId}-${Date.now()}`;
    const slideName = `Slide ${(activeSection?.slides.length ?? 0) + 1}`;

    if (repo) {
      const ok = await runStructural(async () => {
        newId = await repo.createSlide(activeSectionId, slideName, activeSection?.slides.length ?? 0);
      });
      if (!ok) return;
    }

    const newSlide: Slide = {
      id: newId,
      sectionId: activeSectionId,
      name: slideName,
      elements: [],
      commentPins: [],
    };
    applyStructural((prev) => ({
      ...prev,
      sections: prev.sections.map((section) => {
        if (section.id !== activeSectionId) return section;
        return { ...section, slides: [...section.slides, newSlide] };
      }),
    }));
    setActiveSlideId(newId);
    setSelectedElementIds([]);
    setSelectedCommentPinId(null);
  }, [activeSectionId, activeSection?.slides.length, applyStructural, repo, runStructural]);

  const deleteSlide = useCallback(
    (slideId: string) => {
      // A slide holds other people's work, so removing one is a planner's call — and never
      // one that can be made on a frozen section.
      if (!canManageRef.current || !canEditRef.current) return;
      if (!activeSection || activeSection.slides.length <= 1) return;
      applyStructural((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => {
          if (section.id !== activeSectionId) return section;
          const slides = section.slides.filter((s) => s.id !== slideId);
          return { ...section, slides };
        }),
      }));
      if (repo) void runStructural(() => repo.deleteSlide(slideId));
      if (activeSlideId === slideId) {
        const remaining = activeSection.slides.filter((s) => s.id !== slideId);
        setActiveSlideId(remaining[0]?.id ?? '');
        setSelectedElementIds([]);
        setSelectedCommentPinId(null);
      }
    },
    [activeSection, activeSectionId, activeSlideId, applyStructural, repo, runStructural]
  );

  /**
   * Freezes one slide's canvas. Comments and votes carry on — a locked slide is closed for
   * redesign, not for discussion.
   *
   * Deliberately not routed through `canEdit`: locking a slide is what makes canEdit false,
   * so gating it there would make a lock impossible to undo.
   */
  const toggleSlideLock = useCallback(
    (slideId: string) => {
      if (!canManageRef.current) return;

      // An approved section freezes its slides without any of them being locked, so the
      // padlock here has to answer approval rather than the lock field — otherwise the
      // first click would "lock" an already-frozen slide and look like it did nothing.
      const owner = boardRef.current.sections.find((sec) =>
        sec.slides.some((sl) => sl.id === slideId)
      );
      if (owner?.status === 'approved') {
        const override = new Set(unlockedSlideIdsRef.current);
        if (override.has(slideId)) override.delete(slideId);
        else override.add(slideId);
        setUnlockedSlideIds(override);
        return;
      }

      const next = new Set(lockedSlideIdsRef.current);
      if (next.has(slideId)) next.delete(slideId);
      else next.add(slideId);

      const section = boardRef.current.sections.find((sec) =>
        sec.slides.some((sl) => sl.id === slideId)
      );
      if (!section) return;

      setLockedSlideIds(next);
      if (!repo) return;

      // Only this section's ids: the field lives on the section, and writing every
      // section's locks into one of them would be nonsense.
      const forSection = section.slides.filter((sl) => next.has(sl.id)).map((sl) => sl.id);
      void repo.setLockedSlides(section.id, forSection).catch((err: unknown) => {
        setLockedSlideIds(lockedSlideIdsRef.current);
        onError(err instanceof Error ? err.message : 'Could not change the lock.');
      });
    },
    [repo, onError]
  );

  const duplicateSlide = useCallback(
    async (slideId: string) => {
      if (!canEditRef.current) return;
      const slide = activeSection?.slides.find((s) => s.id === slideId);
      if (!slide) return;
      let newId = `slide-${activeSectionId}-${Date.now()}`;

      if (repo) {
        const idx = activeSection?.slides.findIndex((s) => s.id === slideId) ?? 0;
        const ok = await runStructural(async () => {
          newId = await repo.createSlide(activeSectionId, `${slide.name} (copy)`, idx + 1);
          // The copy's canvas is written here rather than left to the autosave, so a
          // duplicate is complete the moment it appears.
          await repo.saveSlide(newId, slide.elements);
        });
        if (!ok) return;
      }

      const duplicated: Slide = {
        ...slide,
        id: newId,
        name: `${slide.name} (copy)`,
        elements: slide.elements.map((el) => ({
          ...el,
          id: `${el.id}-copy-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        })),
        commentPins: slide.commentPins.map((pin) => ({
          ...pin,
          id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        })),
      };
      applyStructural((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => {
          if (section.id !== activeSectionId) return section;
          const idx = section.slides.findIndex((s) => s.id === slideId);
          const slides = [...section.slides];
          slides.splice(idx + 1, 0, duplicated);
          return { ...section, slides };
        }),
      }));
      setActiveSlideId(newId);
    },
    [activeSection, activeSectionId, applyStructural, repo, runStructural]
  );

  /**
   * Take a copy of a slide, to be pasted into another section.
   *
   * The snapshot is taken now rather than read back at paste time: the point of a copy is
   * that the two go their own ways, so what lands is the slide as it was when it was
   * copied, and editing either one afterwards leaves the other alone.
   *
   * Its comment threads stay behind. A thread is a conversation about a slide, held by the
   * people who had it — pasting a second copy of it into another section would put words
   * in their mouths about a slide they have never seen.
   */
  const copySlide = useCallback(
    (slideId: string): boolean => {
      const slide = activeSection?.slides.find((s) => s.id === slideId);
      if (!slide) return false;
      cutRef.current = {
        kind: 'slide',
        slide: { ...slide, elements: slide.elements.map((el) => ({ ...el })), commentPins: [] },
        clipboardText: SLIDE_CLIPBOARD_MARKER,
      };
      setCopiedSlideName(slide.name);
      return true;
    },
    [activeSection]
  );

  /**
   * Put the copied slide into the section being looked at now, after the last slide.
   *
   * Its pictures are re-registered rather than shared: a vote belongs to an image on a
   * slide, and pointing the copy at the same rows would have it arrive carrying whatever
   * the original had collected. Same files, same URLs — nothing is re-uploaded — but its
   * own images, so its own votes. Comment threads are dropped at copy time.
   */
  const pasteSlide = useCallback(async () => {
    if (!canEditRef.current) return;
    const held = cutRef.current;
    if (!held || held.kind !== 'slide') return;
    const section = boardRef.current.sections.find((s) => s.id === activeSectionId);
    if (!section) return;

    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    // Named "(copy)" only where the original is, since two sections each holding a slide
    // called Ceremony is not a clash — it is the same idea in two places.
    const sameSection = section.slides.some((s) => s.id === held.slide.id);
    const name = sameSection ? `${held.slide.name} (copy)` : held.slide.name;

    const used = Array.from(
      new Set(held.slide.elements.filter((el) => el.type === 'image').map((el) => el.imageId))
    );
    const imageMap = new Map<string, string>();
    const fresh: BoardImage[] = [];
    for (const imageId of used) {
      const source = boardRef.current.images.find((img) => img.id === imageId);
      if (!source) continue;
      let newImageId = `img-${stamp}-${imageMap.size}`;
      if (repo && identity) {
        try {
          newImageId = await repo.createImage(identity.moodboardId, source.url);
        } catch {
          onError?.('That slide could not be pasted. Please try again.');
          return;
        }
      }
      imageMap.set(imageId, newImageId);
      // The copy is its own picture, so it starts with no vote on it.
      fresh.push({ ...source, id: newImageId, sectionId: activeSectionId, clientVote: undefined });
    }

    const elements = held.slide.elements
      .map((el, i) => {
        const copy = { ...el, id: `${el.id}-paste-${stamp}-${i}` };
        if (copy.type !== 'image') return copy;
        const mapped = imageMap.get(copy.imageId);
        // A picture that could not be re-registered would render as a hole; leaving it out
        // is the honest outcome, and the rest of the slide still arrives.
        return mapped ? { ...copy, imageId: mapped } : null;
      })
      .filter((el): el is CanvasElement => el !== null);

    let newId = `slide-${activeSectionId}-${stamp}`;
    if (repo) {
      const ok = await runStructural(async () => {
        newId = await repo.createSlide(activeSectionId, name, section.slides.length);
        // Written here rather than left to the autosave, so the pasted slide is whole the
        // moment it appears — background included, which is the slide's formatting as much
        // as anything drawn on it.
        await repo.saveSlide(newId, elements, held.slide.background);
      });
      if (!ok) return;
    }

    applyStructural((prev) => ({
      ...prev,
      images: [...prev.images, ...fresh],
      sections: prev.sections.map((s) =>
        s.id === activeSectionId
          ? {
              ...s,
              slides: [...s.slides, { ...held.slide, id: newId, name, elements, commentPins: [] }],
            }
          : s
      ),
    }));
    setActiveSlideId(newId);
  }, [activeSectionId, applyStructural, identity, onError, repo, runStructural]);

  // Paste reaches this through a ref: it runs inside a clipboard listener that is set up
  // before this point in the file, and re-registering that listener on every board change
  // would mean losing a keystroke mid-gesture.
  const pasteSlideRef = useRef(pasteSlide);
  pasteSlideRef.current = pasteSlide;


  const setSectionBrief = useCallback(
    (sectionId: string, text: string) => {
      if (!canManageRef.current) return;
      applyStructural((prev) => ({
        ...prev,
        sections: prev.sections.map((section) =>
          section.id === sectionId ? { ...section, visionBrief: text } : section
        ),
      }));
      // The brief commits on blur, so this is once per edit rather than once per keystroke.
      if (repo) void runStructural(() => repo.updateSection(sectionId, { visionBrief: text }));
    },
    [applyStructural, repo, runStructural]
  );

  const summarizeVision = useCallback(() => {
    const sectionId = activeSectionId;
    setIsSummarizing(true);
    setTimeout(() => {
      setSectionBrief(sectionId, AI_VISION_BRIEF);
      setIsSummarizing(false);
    }, 1200);
  }, [activeSectionId, setSectionBrief]);

  const updateVisionBrief = useCallback(
    (text: string) => {
      setSectionBrief(activeSectionId, text.trim());
    },
    [activeSectionId, setSectionBrief]
  );

  /**
   * The board's working colors, shared by every color control on the canvas.
   *
   * Written immediately rather than left to the autosave: it belongs to the moodboard row,
   * not to a slide's canvas, so the slide saver never looks at it.
   */
  const setPalette = useCallback(
    (colors: string[]) => {
      // The palette is working material, not governance: a client with write access picks
      // colors like anyone else.
      if (!canWriteRef.current) return;
      applyStructural((prev) => ({ ...prev, palette: colors }));
      if (!repo || !identity) return;
      void repo.setPalette(identity.moodboardId, colors).catch((err: unknown) => {
        onError(err instanceof Error ? err.message : 'Could not save the palette.');
        void loadBoardRef.current?.(true);
      });
    },
    [repo, identity, applyStructural, onError]
  );


  const createPalette = useCallback(
    async (name: string, colors: string[]): Promise<string | null> => {
      // Same rule as the colors themselves: working material, not governance.
      if (!canWriteRef.current) return null;
      const clean = colors.map((c) => c.trim()).filter(Boolean);
      if (!name.trim() || clean.length === 0) return null;

      const order = boardRef.current.palettes.length;
      if (!repo || !identity) {
        // Harness with no repo: keep it in memory so the UI can still be exercised.
        const id = `local-${Date.now()}`;
        applyPalettes((prev) => ({
          ...prev,
          palettes: [...prev.palettes, { id, name: name.trim(), colors: clean, order }],
        }));
        return id;
      }

      try {
        const id = await repo.createPalette(identity.moodboardId, name.trim(), clean, order);
        // Read the list back rather than appending a guess. The optimistic copy was right
        // in every case I could reproduce and wrong on the real board often enough to be
        // reported twice; asking the database costs one small query per palette created,
        // and cannot disagree with it.
        try {
          const fresh = await repo.listPalettes(identity.moodboardId);
          applyPalettes((prev) => ({ ...prev, palettes: fresh }));
        } catch {
          // The row exists either way — fall back to showing it rather than nothing.
          applyPalettes((prev) => ({
            ...prev,
            palettes: [...prev.palettes, { id, name: name.trim(), colors: clean, order }],
          }));
        }
        return id;
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Could not save the palette.');
        return null;
      }
    },
    [repo, identity, applyPalettes, onError]
  );

  const updatePalette = useCallback(
    async (paletteId: string, patch: { name: string; colors: string[] }): Promise<boolean> => {
      if (!canWriteRef.current) return false;
      const clean = patch.colors.map((c) => c.trim()).filter(Boolean);
      const name = patch.name.trim();
      if (!name || clean.length === 0) return false;

      const previous = boardRef.current.palettes;
      applyPalettes((prev) => ({
        ...prev,
        palettes: prev.palettes.map((p) =>
          p.id === paletteId ? { ...p, name, colors: clean } : p
        ),
      }));
      if (!repo) return true;

      try {
        await repo.updatePalette(paletteId, { name, colors: clean });
        return true;
      } catch (err) {
        // Same reasoning as delete: put the old one back rather than reload the board and
        // take unsaved canvas work with it.
        applyPalettes((prev) => ({ ...prev, palettes: previous }));
        onError(err instanceof Error ? err.message : 'Could not save the palette.');
        return false;
      }
    },
    [repo, applyPalettes, onError]
  );

  const deletePalette = useCallback(
    (paletteId: string) => {
      if (!canWriteRef.current) return;
      const previous = boardRef.current.palettes;
      applyPalettes((prev) => ({
        ...prev,
        palettes: prev.palettes.filter((p) => p.id !== paletteId),
      }));
      if (!repo) return;
      void repo.deletePalette(paletteId).catch((err: unknown) => {
        // Put it back rather than reloading: a reload would also throw away unsaved canvas
        // work, and the only thing that failed here is one row.
        applyPalettes((prev) => ({ ...prev, palettes: previous }));
        onError(err instanceof Error ? err.message : 'Could not delete the palette.');
      });
    },
    [repo, applyPalettes, onError]
  );

  /**
   * Lays a palette down the middle of the slide as one swatch per color.
   *
   * Separate elements rather than one block: the ask was that a single color can be pulled
   * bigger, and that is only possible if each one is its own element. They land aligned and
   * evenly spaced, so the column reads as a set until someone deliberately breaks it.
   */
  const placePalette = useCallback(
    (paletteId: string) => {
      if (!activeSlide) return;
      const palette = boardRef.current.palettes.find((p) => p.id === paletteId);
      if (!palette || palette.colors.length === 0) return;

      const n = palette.colors.length;
      const margin = 60;
      const available = SLIDE_WIDTH - margin * 2;
      // Chips as wide as they can be without the row outgrowing the slide, and never so
      // wide that a two-color palette lands as two slabs.
      const cell = Math.min(150, available / (n + (n - 1) * 0.12));
      const width = Math.round(cell * n + cell * 0.12 * (n - 1));
      const height = Math.round(cell * 1.25);
      const baseZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);

      const group: CanvasElement = {
        id: `palette-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'paletteGroup',
        colors: [...palette.colors],
        showHex: true,
        x: Math.round((SLIDE_WIDTH - width) / 2),
        y: Math.round((SLIDE_HEIGHT - height) / 2),
        width,
        height,
        rotation: 0,
        zIndex: baseZ + 1,
        createdBy: currentUserId,
      };

      commit((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => {
          if (section.id !== activeSectionId) return section;
          return {
            ...section,
            slides: section.slides.map((slide) =>
              slide.id === activeSlideId
                ? { ...slide, elements: [...slide.elements, group] }
                : slide
            ),
          };
        }),
      }));
      setSelectedElementIds([group.id]);
    },
    [activeSlide, activeSectionId, activeSlideId, commit, currentUserId]
  );

  /**
   * Opens a placed palette into its parts.
   *
   * The pieces land exactly where the group was drawing them, so nothing appears to move:
   * unlocking is a change in what you can grab, not in what you see. Each color becomes a
   * chip and a real text element, so the hex can be retyped into something else — "Shell
   * cream", say — which is the usual reason for opening one.
   *
   * One-way on purpose. Re-grouping arbitrary elements is a different feature, and the
   * palette is still in the menu if the grouped version is wanted again.
   */
  const ungroupElement = useCallback(
    (elementId: string) => {
      if (!activeSlide) return;
      const group = activeSlide.elements.find((el) => el.id === elementId);
      if (!group || group.type !== 'paletteGroup') return;

      const cells = paletteGroupCells(group.width, group.colors.length);
      // The labels keep the typeface the group was wearing, so opening a palette changes
      // what you can grab and nothing about how it looks.
      const font = group.fontFamily ?? 'display';
      const showHex = group.showHex !== false;
      const caption = swatchCaption(group.height);
      const chipH = showHex ? group.height - caption.captionH - caption.gap : group.height;
      const stamp = Date.now();

      const parts: CanvasElement[] = group.colors.flatMap((color, i) => {
        const x = Math.round(group.x + i * (cells.width + cells.gap));
        const width = Math.round(cells.width);
        const chip: CanvasElement = {
          id: `sw-${stamp}-${i}`,
          type: 'swatch',
          color,
          showHex: false,
          fontFamily: font,
          x,
          y: group.y,
          width,
          height: Math.round(chipH),
          rotation: group.rotation,
          zIndex: group.zIndex + i * 2,
          createdBy: currentUserId,
        };
        if (!showHex) return [chip];
        const label: CanvasElement = {
          id: `sw-${stamp}-${i}-hex`,
          type: 'text',
          content: color.toUpperCase(),
          x,
          y: Math.round(group.y + group.height - caption.captionH),
          width,
          height: Math.round(caption.captionH),
          rotation: group.rotation,
          zIndex: group.zIndex + i * 2 + 1,
          fontSize: Math.round(caption.fontSize),
          fontFamily: font,
          color: '#6b645a',
          align: 'center',
          lineHeight: 1,
          createdBy: currentUserId,
        };
        return [chip, label];
      });

      commit((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => ({
          ...section,
          slides: section.slides.map((slide) =>
            slide.id === activeSlideId
              ? {
                  ...slide,
                  elements: [...slide.elements.filter((el) => el.id !== elementId), ...parts],
                }
              : slide
          ),
        })),
      }));
      setSelectedElementIds(parts.map((el) => el.id));
    },
    [activeSlide, activeSlideId, commit, currentUserId]
  );

  /**
   * Every slide on the board in order, flattened across sections.
   *
   * Presenting walks the whole deck rather than stopping at the end of a section — a
   * moodboard is shown to a client start to finish, and the section boundaries are an
   * editing concept, not something the audience should hit a wall at.
   */
  const slideSequence = useMemo(
    () => board.sections.flatMap((section) => section.slides.map((slide) => ({ sectionId: section.id, slideId: slide.id }))),
    [board.sections]
  );

  const stepSlide = useCallback(
    (delta: number) => {
      const idx = slideSequence.findIndex((s) => s.slideId === activeSlideId);
      const next = slideSequence[idx + delta];
      if (idx === -1 || !next) return;
      // Crossing into another section changes it without the usual side effects of
      // setActiveSectionId, which would jump to that section's first slide.
      if (next.sectionId !== activeSectionId) setActiveSectionIdState(next.sectionId);
      setActiveSlideId(next.slideId);
      setSelectedElementIds([]);
      setSelectedCommentPinId(null);
    },
    [slideSequence, activeSlideId, activeSectionId]
  );

  const goToNextSlide = useCallback(() => stepSlide(1), [stepSlide]);

  const goToPrevSlide = useCallback(() => stepSlide(-1), [stepSlide]);



  /**
   * Resolution belongs to the thread, not to one comment inside it.
   *
   * The drawer only offers resolve on a thread's first comment and treats a pin as resolved
   * when every comment in it is, so thread-level is what the interface has always meant.
   * Marking them all keeps `isPinResolved` working untouched.
   */
  const setThreadResolved = useCallback(
    (pinId: string, resolved: boolean) => {
      // Only an admin closes or reopens a thread. The buttons are hidden for everyone
      // else; this is the same rule somewhere it cannot be clicked around.
      if (!isAdminRef.current) return;
      const apply = () =>
        applyComments((prev) => {
          const found = findPinInBoard(prev.sections, pinId);
          if (!found) return prev;
          return updateSlidePins(prev, found.slideId, (pins) =>
            pins.map((pin) =>
              pin.id === pinId
                ? {
                    ...pin,
                    comments: markResolved(pin.comments, resolved, currentUserName),
                  }
                : pin
            )
          );
        });

      if (!repo) {
        apply();
        return;
      }
      void writeThrough(
        () => repo.setThreadResolved(pinId, resolved, currentUserId),
        apply,
        resolved ? 'Could not resolve that thread.' : 'Could not reopen that thread.'
      );
    },
    [repo, applyComments, writeThrough, currentUserId, currentUserName]
  );

  const resolveComment = useCallback(
    (pinId: string) => setThreadResolved(pinId, true),
    [setThreadResolved]
  );

  const addComment = useCallback(
    (pinId: string, text: string) => {
      const body = text.trim();
      if (!body) return;

      const makeComment = (id: string): Comment => ({
        id,
        authorId: currentUserId,
        authorName: currentUserName,
        authorInitials: currentUserInitials,
        // Without this a comment you just wrote shows initials while every older one shows
        // a face, until the next load quietly swaps it.
        authorPhotoUrl: currentUserPhotoUrl,
        text: body,
        // Real rows carry Created Date; this is what the drawer shows until the next load.
        timestamp: new Date().toISOString(),
      });

      const appendTo = (targetPinId: string, comment: Comment, threadId?: string) =>
        applyComments((prev) => {
          const found = findPinInBoard(prev.sections, targetPinId);
          if (!found) return prev;
          return updateSlidePins(prev, found.slideId, (pins) =>
            pins.map((pin) =>
              pin.id === targetPinId
                ? { ...pin, id: threadId ?? pin.id, comments: [...pin.comments, comment] }
                : pin
            )
          );
        });

      if (!repo || !identity) {
        appendTo(pinId, makeComment(`c-${Date.now()}`));
        return;
      }

      const found = findPinInBoard(boardRef.current.sections, pinId);
      if (!found) return;
      const isPending = found.pin.comments.length === 0;

      void writeThrough(
        async () => {
          // The thread row is created with its first comment, so an abandoned pin never
          // becomes a permanent empty thread that everyone afterwards has to look at.
          const threadId = isPending
            ? await repo.createThread(identity.moodboardId, found.slideId, found.pin.x, found.pin.y)
            : pinId;
          const commentId = await repo.createComment(threadId, body, currentUserName);
          return { threadId, commentId };
        },
        ({ threadId, commentId }) => {
          appendTo(pinId, makeComment(commentId), isPending ? threadId : undefined);
          // The pin's id becomes the thread's, so the open drawer keeps pointing at it.
          if (isPending) setSelectedCommentPinId(threadId);
        },
        'Could not post that comment.'
      );
    },
    [
      repo,
      identity,
      applyComments,
      writeThrough,
      currentUserId,
      currentUserName,
      currentUserInitials,
      currentUserPhotoUrl,
    ]
  );

  const editComment = useCallback(
    (pinId: string, commentId: string, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      const apply = () =>
        applyComments((prev) => {
          const found = findPinInBoard(prev.sections, pinId);
          if (!found) return prev;
          return updateSlidePins(prev, found.slideId, (pins) =>
            pins.map((pin) =>
              pin.id === pinId
                ? {
                    ...pin,
                    comments: updatePinComments(pin.comments, commentId, (c) => ({
                      ...c,
                      text: trimmed,
                      edited: true,
                    })),
                  }
                : pin
            )
          );
        });

      if (!repo) {
        apply();
        return;
      }
      void writeThrough(
        () => repo.updateComment(commentId, trimmed),
        apply,
        'Could not save that edit.'
      );
    },
    [repo, applyComments, writeThrough]
  );

  const reopenComment = useCallback(
    (pinId: string) => setThreadResolved(pinId, false),
    [setThreadResolved]
  );

  const deleteComment = useCallback(
    (pinId: string, commentId: string) => {
      const found = findPinInBoard(boardRef.current.sections, pinId);
      // Deleting the only comment takes the pin with it — an empty thread is a pin that
      // opens onto nothing.
      const isLast =
        !!found && found.pin.comments.length === 1 && found.pin.comments[0].id === commentId;

      const apply = () =>
        applyComments((prev) => {
          const at = findPinInBoard(prev.sections, pinId);
          if (!at) return prev;
          return updateSlidePins(prev, at.slideId, (pins) =>
            pins
              .map((pin) =>
                pin.id === pinId
                  ? { ...pin, comments: removePinComment(pin.comments, commentId) }
                  : pin
              )
              .filter((pin) => pin.id !== pinId || pin.comments.length > 0)
          );
        });

      if (!repo) {
        apply();
        return;
      }
      void writeThrough(
        async () => {
          await repo.deleteComment(commentId);
          if (isLast) await repo.deleteThread(pinId);
        },
        () => {
          apply();
          if (isLast) setSelectedCommentPinId(null);
        },
        'Could not delete that comment.'
      );
    },
    [repo, applyComments, writeThrough]
  );

  const pinSuggestion = useCallback(
    (suggestionId: string) => {
      const suggestion = board.suggestions.find((s) => s.id === suggestionId);
      if (!suggestion || !activeSlide) return;

      const imageId = `img-${Date.now()}`;
      const newImage: BoardImage = {
        id: imageId,
        sectionId: activeSectionId,
        url: suggestion.url,
        tags: ['Suggested', 'Pinned'],
      };

      const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
      const el = defaultImageElement(imageId, maxZ + 1);
      el.createdBy = currentUserId;

      commit((prev) => ({
        ...prev,
        images: [...prev.images, newImage],
        sections: prev.sections.map((section) => {
          if (section.id !== activeSectionId) return section;
          return {
            ...section,
            imageCount: section.imageCount + 1,
            slides: section.slides.map((slide) => {
              if (slide.id !== activeSlideId) return slide;
              return { ...slide, elements: [...slide.elements, el] };
            }),
          };
        }),
        suggestions: prev.suggestions.filter((s) => s.id !== suggestionId),
      }));

      setSelectedElementIds([el.id]);
    },
    [board.suggestions, activeSectionId, activeSlide, activeSlideId, commit]
  );

  const refreshSuggestions = useCallback(() => {
    const extras = [
      {
        id: `s-${Date.now()}-1`,
        url: 'https://images.unsplash.com/photo-1606216794074-735e91aa2c92?w=300&h=220&fit=crop',
        alt: 'Newlywed couple outdoors',
      },
      {
        id: `s-${Date.now()}-2`,
        url: 'https://images.unsplash.com/photo-1522673607200-164d1b6ce486?w=300&h=220&fit=crop',
        alt: 'Outdoor ceremony chairs',
      },
      {
        id: `s-${Date.now()}-3`,
        url: 'https://images.unsplash.com/photo-1511795409834-ef04bbd61622?w=300&h=220&fit=crop',
        alt: 'Reception table setting',
      },
      {
        id: `s-${Date.now()}-4`,
        url: 'https://images.unsplash.com/photo-1487530811176-3780de880c2d?w=300&h=220&fit=crop',
        alt: 'Bridal bouquet close-up',
      },
    ];
    commit((prev) => ({ ...prev, suggestions: extras }));
  }, [commit]);

  const addUploadedImage = useCallback(
    (url: string, tags: string[] = ['Uploaded'], id?: string) => {
      if (!activeSlide || !activeSlideId) return;

      const imageId = id ?? `img-${Date.now()}`;
      const newImage: BoardImage = {
        id: imageId,
        sectionId: activeSectionId,
        url,
        tags,
      };

      const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
      const el = defaultImageElement(imageId, maxZ + 1);

      commit((prev) => ({
        ...prev,
        images: [...prev.images, newImage],
        sections: prev.sections.map((section) => {
          if (section.id !== activeSectionId) return section;
          return {
            ...section,
            imageCount: section.imageCount + 1,
            slides: section.slides.map((slide) => {
              if (slide.id !== activeSlideId) return slide;
              return { ...slide, elements: [...slide.elements, el] };
            }),
          };
        }),
      }));

      setSelectedElementIds([el.id]);
    },
    [activeSlide, activeSlideId, activeSectionId, commit, currentUserId]
  );

  const [isUploading, setIsUploading] = useState(false);

  /**
   * Uploads a file to Bubble's storage and places it on the active slide.
   *
   * The file has to reach real storage before anything is added to the board. The old code
   * put a `URL.createObjectURL` blob straight into board state — fine on screen, but the
   * moment that got saved the board held a URL that dies with the page, and the image was
   * gone for good on the next reload.
   */
  const uploadAndAddImage = useCallback(
    async (file: File, tags: string[] = ['Uploaded']) => {
      // Checked before the upload, not after: the file and the Moodboard Image row are
      // created first, so a refusal at the end would leave both behind with no element
      // pointing at them, and say nothing.
      if (!canEditRef.current) return;
      setIsUploading(true);
      inFlightWritesRef.current += 1;
      try {
        const url = await uploadFile(file);
        const id = repo && identity ? await repo.createImage(identity.moodboardId, url) : undefined;
        addUploadedImage(url, tags, id);
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Could not upload that image.');
      } finally {
        inFlightWritesRef.current -= 1;
        setIsUploading(false);
      }
    },
    [uploadFile, repo, identity, addUploadedImage, onError]
  );


  const deleteSelection = useCallback(() => {
    if (!activeSlideId) return;
    deleteElements(activeSlideId, selectedElementIds);
  }, [activeSlideId, selectedElementIds, deleteElements]);

  /**
   * What an element puts on the system clipboard.
   *
   * Paste recognises our own elements by matching this back, so it has to be something the
   * clipboard will actually take: writing an empty string leaves the previous contents in
   * place on some browsers, and then a pasted shape came back as a text box of whatever
   * had been copied before it. Anything with no words of its own gets the zero-width
   * marker — invisible if it is ever pasted into another app, but a real change.
   */
  const clipboardTextFor = (elements: readonly CanvasElement[]): string => {
    const parts = elements.map((el) => {
      if (el.type === 'text') return el.content;
      if (el.type === 'swatch') return el.color;
      if (el.type === 'paletteGroup') return el.colors.join(' ');
      return '';
    });
    const text = parts.filter(Boolean).join('\n');
    return text || CLIPBOARD_MARKER;
  };

  const cutSelection = useCallback(
    (writeClipboard: (text: string) => void): boolean => {
      if (!activeSlideId) return false;
      // The whole selection, not one of it. Cut used to carry a single element because
      // paste could only put a single element back; now that both ends take a list, cutting
      // five and pasting five is the same gesture as cutting one.
      const selected = (activeSlide?.elements ?? []).filter((el) =>
        selectedElementIds.includes(el.id)
      );
      // Cut is a delete with a copy on the side, so it answers to the same rule: a client
      // cannot take someone else's element off the slide. A mixed selection cuts the part
      // that is theirs, which is what deleting it would do.
      const elements = selected.filter((el) => canDeleteElementRef.current(el));
      if (!elements.length) return false;
      // Chrome can deliver both keydown and the native cut event for one
      // gesture; only the first should actually remove anything.
      if (Date.now() - lastCutAtRef.current < 300) return false;
      lastCutAtRef.current = Date.now();

      const clipboardText = clipboardTextFor(elements);
      cutRef.current = { kind: 'elements', elements, clipboardText };
      writeClipboard(clipboardText);
      deleteElements(
        activeSlideId,
        elements.map((el) => el.id)
      );
      return true;
    },
    [activeSlide, activeSlideId, selectedElementIds, deleteElements]
  );

  // The native cut event: the reliable hook for the gesture, and the only place
  // the system clipboard can be set synchronously.
  useEffect(() => {
    const onCut = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const did = cutSelection((text) => e.clipboardData?.setData('text/plain', text));
      if (did) e.preventDefault();
    };
    const onCutScoped = (e: ClipboardEvent) => {
      if (!rootEl.contains(document.activeElement)) return;
      onCut(e);
    };
    document.addEventListener('cut', onCutScoped);
    return () => document.removeEventListener('cut', onCutScoped);
  }, [cutSelection, rootEl]);

  /**
   * Put elements back on the slide, offset from where they came from.
   *
   * Offset as a set rather than one by one, so a pasted group keeps its arrangement — five
   * chips that were in a row come back as a row, nudged, not stacked on one another.
   */
  const insertElements = useCallback(
    (elements: readonly CanvasElement[]) => {
      if (!activeSlide || !activeSlideId || !elements.length) return;
      if (!canEditRef.current) return;
      const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
      // One offset for the whole set, clamped by the element that would fall off first.
      const dx = Math.min(
        PASTE_OFFSET,
        ...elements.map((el) => Math.max(0, SLIDE_WIDTH - el.width - el.x))
      );
      const dy = Math.min(
        PASTE_OFFSET,
        ...elements.map((el) => Math.max(0, SLIDE_HEIGHT - el.height - el.y))
      );
      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const copies = elements.map(
        (element, i) =>
          ({
            ...element,
            id: `el-paste-${stamp}-${i}`,
            // A pasted copy belongs to whoever pasted it, not to whoever made the original.
            createdBy: currentUserId,
            x: element.x + dx,
            y: element.y + dy,
            zIndex: maxZ + 1 + i,
          }) as CanvasElement
      );

      commit((prev) => ({
        ...prev,
        sections: prev.sections.map((section) => ({
          ...section,
          slides: section.slides.map((slide) =>
            slide.id === activeSlideId
              ? { ...slide, elements: [...slide.elements, ...copies] }
              : slide
          ),
        })),
      }));
      setSelectedElementIds(copies.map((el) => el.id));
    },
    [activeSlide, activeSlideId, commit, currentUserId]
  );

  /**
   * Copy: the whole selection, and nothing is removed.
   *
   * Separate from cut because the rules differ — cut is a delete, so a client may only cut
   * what is theirs, while copying someone else's element and pasting your own copy of it
   * takes nothing away from them.
   */
  const copySelection = useCallback(
    (writeClipboard: (text: string) => void): boolean => {
      if (!activeSlideId || !canEditRef.current) return false;
      const elements = (activeSlide?.elements ?? []).filter((el) =>
        selectedElementIds.includes(el.id)
      );
      // Nothing picked out on the slide means the slide itself is what is selected — the
      // same reading the background control uses — so Cmd+C copies the whole thing.
      if (!elements.length) {
        if (Date.now() - lastCopyAtRef.current < 300) return false;
        if (!copySlide(activeSlideId)) return false;
        lastCopyAtRef.current = Date.now();
        writeClipboard(SLIDE_CLIPBOARD_MARKER);
        return true;
      }
      // Chrome delivers both keydown and the native copy event for one gesture.
      if (Date.now() - lastCopyAtRef.current < 300) return false;
      lastCopyAtRef.current = Date.now();

      const clipboardText = clipboardTextFor(elements);
      cutRef.current = { kind: 'elements', elements, clipboardText };
      writeClipboard(clipboardText);
      return true;
    },
    [activeSlide, activeSlideId, selectedElementIds, copySlide]
  );

  // The native copy event, for the same reason cut listens for its own: it is the only
  // place the system clipboard can be written synchronously.
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      // Editing a text box copies the words, not the element — isTypingTarget is what
      // tells the two apart, and it reads the focused element rather than the DOM
      // selection, which the host page can leave lying around non-collapsed.
      if (isTypingTarget(e.target)) return;
      const did = copySelection((text) => e.clipboardData?.setData('text/plain', text));
      if (did) e.preventDefault();
    };
    const onCopyScoped = (e: ClipboardEvent) => {
      if (!rootEl.contains(document.activeElement)) return;
      onCopy(e);
    };
    document.addEventListener('copy', onCopyScoped);
    return () => document.removeEventListener('copy', onCopyScoped);
  }, [copySelection, rootEl]);

  // Paste: an image on the clipboard lands as an image element, text as a text
  // box, and an element cut from the canvas comes back with its own styling.
  // Ignored while typing in a field.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const data = e.clipboardData;
      if (!data) return;

      const imageItem = Array.from(data.items).find(
        (item) => item.kind === 'file' && item.type.startsWith('image/')
      );
      if (imageItem) {
        const file = imageItem.getAsFile();
        if (file) {
          e.preventDefault();
          cutRef.current = null;
          void uploadAndAddImage(file, ['Pasted']);
          return;
        }
      }

      const text = data.getData('text/plain').trim();
      const cut = cutRef.current;

      // Our own cut still owns the clipboard, so restore the real element.
      if (cut && (text === cut.clipboardText.trim() || text === cut.clipboardText)) {
        e.preventDefault();
        if (cut.kind === 'slide') void pasteSlideRef.current();
        else insertElements(cut.elements);
        return;
      }

      if (text) {
        e.preventDefault();
        cutRef.current = null;
        addTextElement(text);
      }
    };
    const onPasteScoped = (e: ClipboardEvent) => {
      if (!rootEl.contains(document.activeElement)) return;
      onPaste(e);
    };
    document.addEventListener('paste', onPasteScoped);
    return () => document.removeEventListener('paste', onPasteScoped);
  }, [uploadAndAddImage, addTextElement, insertElements, rootEl]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const typing = isTypingTarget(e.target);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        // The browser's Save Page dialog is never what someone wants here.
        e.preventDefault();
        void saverRef.current.flush();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (typing) return;
        e.preventDefault();
        undo();
        return;
      }

      // Copy is driven by the native copy event above, which is the only place the
      // clipboard can be written synchronously. This is the fallback for a browser that
      // delivers no copy event when nothing on the page is selected — it runs a moment
      // later, and stands down if the real event did arrive.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        if (typing) return;
        const at = Date.now();
        window.setTimeout(() => {
          if (lastCopyAtRef.current >= at) return;
          copySelection((text) => {
            void navigator.clipboard?.writeText(text).catch(() => {});
          });
        }, 60);
        return;
      }

      // Cut: take the selection off the canvas and onto the clipboard.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'x') {
        if (typing) return;
        const did = cutSelection((text) => {
          // Best effort here — claiming the clipboard is what makes a later
          // paste recognisable as ours, but it is fine if the browser blocks it.
          void navigator.clipboard?.writeText(text).catch(() => {});
        });
        if (did) e.preventDefault();
        return;
      }

      // The arrow keys nudge whatever is selected: one slide unit, or ten with Shift, for
      // the last pixel of alignment a drag cannot reach. The whole burst is one undo entry
      // — holding an arrow for a second would otherwise fill the undo stack with fifty
      // one-pixel steps and leave nothing to go back to.
      if (!typing && NUDGES[e.key] && selectedElementIds.length && activeSlideId) {
        e.preventDefault();
        const [dx, dy] = NUDGES[e.key];
        const step = e.shiftKey ? 10 : 1;
        if (nudgeEndRef.current === null) beginInteraction();
        else window.clearTimeout(nudgeEndRef.current);
        nudgeSelection(dx * step, dy * step);
        // Closed on a pause rather than on keyup, so a run of separate taps while lining
        // something up stays one step too.
        nudgeEndRef.current = window.setTimeout(() => {
          nudgeEndRef.current = null;
          endInteraction();
        }, NUDGE_SETTLE);
        return;
      }

      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedElementIds.length &&
        activeSlideId &&
        !typing
      ) {
        e.preventDefault();
        deleteSelection();
      }
    };
    rootEl.addEventListener('keydown', handleKeyDown);
    return () => rootEl.removeEventListener('keydown', handleKeyDown);
  }, [
    selectedElementIds,
    activeSlideId,
    deleteSelection,
    undo,
    cutSelection,
    copySelection,
    nudgeSelection,
    beginInteraction,
    endInteraction,
    rootEl,
  ]);

  return (
    <BoardContext.Provider
      value={{
        board,
        role,
        activeSectionId,
        setActiveSectionId,
        activeSlideId,
        setActiveSlideId: (id: string) => {
          void saverRef.current.flush();
          setActiveSlideId(id);
        },
        activeSlide,
        selectedElementId,
        selectedElementIds,
        deleteSelection,
        moveSelectionBy,
        copySlide,
        pasteSlide,
        copiedSlideName,
        selectedCommentPinId,
        selectedCommentPin,
        selectElement,
        selectElements,
        collapseSelectionTo,
        isSlideSelected,
        selectSlide,
        selectCommentPin: selectCommentPinExclusive,
        isPlacingComment,
        setPlacingComment,
        placeCommentPin,
        moveCommentPin,
        goToPin,
        saveAsTemplate,
        applyTemplate,
        startFromScratch,
        listTemplates,
        isCloning,
        editingSectionId,
        requestEditSection,
        voteImage,
        visionBrief,
        updateVisionBrief,
        setPalette,
        createPalette,
        updatePalette,
        deletePalette,
        placePalette,
        ungroupElement,
        summarizeVision,
        isSummarizing,
        isCommentsOpen,
        setCommentsOpen,
        isPresenting,
        setPresenting,
        goToNextSlide,
        goToPrevSlide,
        resolveComment,
        addComment,
        editComment,
        reopenComment,
        deleteComment,
        currentUserId,
        undo,
        isLoading,
        exportPdf: pdf.exportPdf,
        isExporting: pdf.isExporting,
        exportTarget: pdf.target,
        saveState: saver.state,
        isDirty: saver.isDirty,
        saveNow: saver.flush,
        lockedSlideIds,
        unlockedSlideIds,
        canEdit,
        canManage,
        canUseTemplates,
        isAdmin,
        canWrite,
        canDeleteElement,
        toggleSlideLock,
        beginInteraction,
        endInteraction,
        canUndo: past.length > 0,
        pinSuggestion,
        refreshSuggestions,
        activeSectionName,
        updateElement,
        deleteElement,
        bringToFront,
        sendToBack,
        addTextElement,
        justAddedTextId,
        clearJustAddedText: () => setJustAddedTextId(null),
        addShapeElement,
        setSlideBackground,
        addSection,
        updateSection,
        deleteSection,
        addSlide,
        deleteSlide,
        duplicateSlide,
        showSuggestionsPanel,
        setShowSuggestionsPanel: showSuggestionsPanelExclusive,
        getImageById,
        addUploadedImage,
        uploadAndAddImage,
        isUploading,
      }}
    >
      {children}
    </BoardContext.Provider>
  );
}

export function useBoard() {
  const ctx = useContext(BoardContext);
  if (!ctx) throw new Error('useBoard must be used within BoardProvider');
  return ctx;
}
