/**
 * Behaviour tests for the read-only lecturer chat reader (#6).
 *
 * The reader is rendered directly with injected loaders, so every case is
 * about what a lecturer sees and what the component asks its scope for —
 * never about the transport, the App shell or the student reader.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  LecturerChatReader,
  NotebookReviewOverlay,
  type LecturerChatMessage,
  type LecturerChatMessagePage,
  type LecturerChatReview,
  type LecturerMessagesQuery,
  type LecturerReviewQuery,
  type LoadLecturerChatMessages,
  type LoadLecturerChatReview,
} from './LecturerChatReader';

const SCOPE = {
  ownerId: 'stu_alex',
  ownerName: 'Alex Tan',
  ownerType: 'student' as const,
  chatId: 'chat-1',
  chatTitle: 'Bus stop redesign',
  notebookTitle: 'Bus stop',
  currentStage: 'Concept generation',
};

const message = (
  id: string,
  role: 'user' | 'assistant',
  content: string,
  created_at: string | null,
  extra: Partial<LecturerChatMessage> = {},
): LecturerChatMessage => ({
  id,
  role,
  content,
  created_at,
  attachments: [],
  ...extra,
});

const NEWEST_PAGE: LecturerChatMessagePage = {
  messages: [
    message('m1', 'user', 'How do commuters feel at the stop?', '2026-09-13T09:00:00+08:00'),
    message('m2', 'assistant', 'They mention crowding and unclear signage.', '2026-09-13T09:01:00+08:00'),
    message('m3', 'user', 'What should we test next?', '2026-09-13T09:05:00+08:00'),
  ],
  next_cursor: 'cursor-older',
};

const OLDER_PAGE: LecturerChatMessagePage = {
  messages: [
    message('m0', 'user', 'What did we observe first?', '2026-09-13T08:50:00+08:00'),
    message('m1', 'assistant', 'OVERLAP SHOULD NOT REPLACE THE ORIGINAL', '2026-09-13T09:00:00+08:00'),
    message('m0b', 'assistant', 'We observed waiting and wayfinding.', '2026-09-13T08:51:00+08:00'),
  ],
  next_cursor: null,
};

const REVIEW: LecturerChatReview = {
  summary: 'Alex compared two boarding concepts and weighed crowding against clarity.',
  conclusion: 'Next step: test the sign concept with commuters.',
  strength_sections: [{ title: 'Framing', items: ['Names the commuter problem clearly'] }],
  improvement_sections: [{ title: 'Evidence', items: ['Add observational notes from the stop'] }],
  stage_reviews: {
    concept: {
      stage_id: 'concept',
      stage: 'Concept generation',
      summary: 'Two concepts were generated.',
      strengths: ['Varied ideas'],
      areas_to_revisit: ['Decide on one test'],
      reasoning_progress: 'Moved from symptoms to a testable idea.',
      facione_scores: {},
    },
  },
  has_personalized_assessment: true,
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const tick = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

const renderReader = (
  overrides: Partial<React.ComponentProps<typeof LecturerChatReader>> = {},
  loadMessages: LoadLecturerChatMessages = vi.fn(async () => NEWEST_PAGE),
  loadReview: LoadLecturerChatReview = vi.fn(async () => REVIEW),
) =>
  render(
    <LecturerChatReader
      {...SCOPE}
      loadMessages={loadMessages}
      loadReview={loadReview}
      {...overrides}
    />,
  );

const turns = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('li.lcr-turn')) as HTMLElement[];

describe('lecturer chat reader transcript', () => {
  it('loads the newest page and displays it oldest to newest with Learner and Coach turns', async () => {
    const loadMessages = vi.fn(async (_query: LecturerMessagesQuery) => NEWEST_PAGE);
    const { container } = renderReader({}, loadMessages);

    expect(await screen.findByText('How do commuters feel at the stop?')).toBeTruthy();
    expect(loadMessages).toHaveBeenCalledTimes(1);
    expect(loadMessages.mock.calls[0][0]).toMatchObject({
      ownerId: 'stu_alex',
      chatId: 'chat-1',
      cursor: null,
    });
    expect(loadMessages.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal);

    const rendered = turns(container);
    expect(rendered.map((turn) => turn.querySelector('.lcr-role')?.textContent)).toEqual([
      'Learner',
      'Coach',
      'Learner',
    ]);
    expect(rendered[0].textContent).toContain('How do commuters feel at the stop?');
    expect(rendered[1].textContent).toContain('They mention crowding and unclear signage.');
    expect(rendered[2].textContent).toContain('What should we test next?');
  });

  it('shows the learner, stage and notebook context in the header without student chrome', async () => {
    const { container } = renderReader();
    await screen.findByText('How do commuters feel at the stop?');

    const header = screen.getByRole('banner', { name: 'Chat header' });
    expect(within(header).getByText('Alex Tan')).toBeTruthy();
    expect(within(header).getByText('Student')).toBeTruthy();
    expect(within(header).getByText('Bus stop redesign')).toBeTruthy();
    expect(within(header).getByText('Concept generation')).toBeTruthy();
    expect(within(header).getByText('Notebook · Bus stop')).toBeTruthy();

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('marks a missing stage and a standalone chat explicitly instead of inventing one', async () => {
    renderReader({ currentStage: null, notebookTitle: null });
    await screen.findByText('How do commuters feel at the stop?');

    const header = screen.getByRole('banner', { name: 'Chat header' });
    expect(within(header).getByText('Not recorded')).toBeTruthy();
    expect(within(header).getByText('Standalone chat')).toBeTruthy();
  });

  it('renders timestamps only where the stored message has one', async () => {
    const page: LecturerChatMessagePage = {
      messages: [
        message('t1', 'user', 'First', '2026-09-13T09:00:00+08:00'),
        message('t2', 'assistant', 'Second', null),
      ],
      next_cursor: null,
    };
    const { container } = renderReader({}, vi.fn(async () => page));
    await screen.findByText('First');

    const rendered = turns(container);
    const time = rendered[0].querySelector('time');
    expect(time).not.toBeNull();
    expect(time?.getAttribute('dateTime')).toBe('2026-09-13T09:00:00+08:00');
    expect(rendered[1].querySelector('time')).toBeNull();
  });

  it('prepends older messages with de-duplication and preserves the reading position', async () => {
    const older = deferred<LecturerChatMessagePage>();
    const loadMessages = vi.fn(async ({ cursor }: { cursor: string | null }) =>
      cursor === 'cursor-older' ? older.promise : NEWEST_PAGE,
    ) as unknown as LoadLecturerChatMessages;
    const { container } = renderReader({}, loadMessages);
    await screen.findByText('How do commuters feel at the stop?');

    const viewport = screen.getByRole('log', { name: 'Transcript' });
    let scrollHeight = 500;
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, get: () => scrollHeight });
    viewport.scrollTop = 100;

    fireEvent.click(screen.getByRole('button', { name: 'Load earlier messages' }));
    expect(loadMessages).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'cursor-older', chatId: 'chat-1' }),
    );

    scrollHeight = 800;
    await act(async () => {
      older.resolve(OLDER_PAGE);
      await older.promise;
    });
    await screen.findByText('What did we observe first?');

    expect(viewport.scrollTop).toBe(400);
    const rendered = turns(container);
    expect(rendered.map((turn) => turn.querySelector('.lcr-role')?.textContent)).toEqual([
      'Learner',
      'Coach',
      'Learner',
      'Coach',
      'Learner',
    ]);
    expect(screen.getAllByText('How do commuters feel at the stop?')).toHaveLength(1);
    expect(screen.queryByText('OVERLAP SHOULD NOT REPLACE THE ORIGINAL')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull();
  });

  it('says No reply saved only for a learner prompt with no saved coach reply', async () => {
    const { container } = renderReader();
    await screen.findByText('How do commuters feel at the stop?');

    const noReply = screen.getAllByText('No reply saved');
    expect(noReply).toHaveLength(1);
    expect(turns(container)[2].textContent).toContain('No reply saved');
    expect(turns(container)[0].textContent).not.toContain('No reply saved');
  });

  it('shows attachment metadata without a download link or remote image', async () => {
    const page: LecturerChatMessagePage = {
      messages: [
        message('a1', 'user', 'Here is the stop photo.', '2026-09-13T09:00:00+08:00', {
          attachments: [
            {
              id: 'att-1',
              title: 'bus-stop.jpg',
              mime: 'image/jpeg',
              kind: 'image',
              size: 2048,
            },
          ],
        }),
      ],
      next_cursor: null,
    };
    const { container } = renderReader({}, vi.fn(async () => page));
    await screen.findByText('Here is the stop photo.');

    expect(screen.getByText('bus-stop.jpg')).toBeTruthy();
    expect(screen.getByText('image/jpeg')).toBeTruthy();
    expect(screen.getByText('2.0 KB')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(container.querySelector('img')).toBeNull();
  });

  it('renders stored content literally and never injects markup or remote images', async () => {
    const payload =
      '<script>window.__pwned = true</script><img src="https://evil.test/pixel.png" onerror="alert(1)">';
    const page: LecturerChatMessagePage = {
      messages: [message('x1', 'user', payload, '2026-09-13T09:00:00+08:00')],
      next_cursor: null,
    };
    const { container } = renderReader({}, vi.fn(async () => page));
    await screen.findByText(payload);

    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows an explicit empty transcript and no composer', async () => {
    renderReader({}, vi.fn(async () => ({ messages: [], next_cursor: null })));

    expect(await screen.findByText('No saved messages in this chat.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows a scoped transcript error and retries only the transcript', async () => {
    const loadMessages = vi.fn(async (_query: LecturerMessagesQuery) => NEWEST_PAGE);
    loadMessages.mockRejectedValueOnce(new Error('network'));
    const loadReview = vi.fn(async (_query: LecturerReviewQuery) => REVIEW);
    renderReader({}, loadMessages, loadReview);

    expect(await screen.findByText("Couldn't load this chat.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry messages' }));

    expect(await screen.findByText('How do commuters feel at the stop?')).toBeTruthy();
    expect(loadMessages).toHaveBeenCalledTimes(2);
    expect(loadReview).not.toHaveBeenCalled();
  });

  it('ignores a stale transcript response after the scope changes', async () => {
    const first = deferred<LecturerChatMessagePage>();
    const second: LecturerChatMessagePage = {
      messages: [message('b1', 'user', 'Bea question', '2026-09-13T10:00:00+08:00')],
      next_cursor: null,
    };
    const loadMessages = vi.fn((query: LecturerMessagesQuery): Promise<LecturerChatMessagePage> =>
      query.ownerId === 'stu_alex' ? first.promise : Promise.resolve(second),
    );
    const { rerender } = renderReader({}, loadMessages);
    await tick();

    rerender(
      <LecturerChatReader
        {...SCOPE}
        ownerId="stu_bea"
        ownerName="Bea Lim"
        chatId="chat-2"
        loadMessages={loadMessages}
        loadReview={vi.fn(async () => REVIEW)}
      />,
    );
    expect(await screen.findByText('Bea question')).toBeTruthy();

    await act(async () => {
      first.resolve(NEWEST_PAGE);
      await first.promise;
    });
    expect(screen.queryByText('How do commuters feel at the stop?')).toBeNull();
    expect(loadMessages.mock.calls[0][0].signal.aborted).toBe(true);
  });

  it('aborts an in-flight older-page read when the scope changes', async () => {
    const older = deferred<LecturerChatMessagePage>();
    const loadMessages = vi.fn((query: LecturerMessagesQuery): Promise<LecturerChatMessagePage> => {
      if (query.ownerId === 'stu_bea') {
        return Promise.resolve({
          messages: [message('b1', 'user', 'Bea question', null)],
          next_cursor: null,
        });
      }
      return query.cursor ? older.promise : Promise.resolve(NEWEST_PAGE);
    });
    const { rerender } = renderReader({}, loadMessages);
    await screen.findByText('How do commuters feel at the stop?');

    fireEvent.click(screen.getByRole('button', { name: 'Load earlier messages' }));
    rerender(
      <LecturerChatReader
        {...SCOPE}
        ownerId="stu_bea"
        chatId="chat-2"
        loadMessages={loadMessages}
        loadReview={vi.fn(async () => REVIEW)}
      />,
    );
    await screen.findByText('Bea question');

    await act(async () => {
      older.resolve(OLDER_PAGE);
      await older.promise;
    });
    expect(screen.queryByText('What did we observe first?')).toBeNull();
    const olderCall = loadMessages.mock.calls.find(([query]) => query.cursor === 'cursor-older');
    expect(olderCall?.[0].signal.aborted).toBe(true);
  });
});

describe('lecturer chat reader summary and review', () => {
  it('does not read the review until Summary or Review opens, then shares one scoped read', async () => {
    const loadReview = vi.fn(async (_query: LecturerReviewQuery) => REVIEW);
    renderReader({}, vi.fn(async () => NEWEST_PAGE), loadReview);
    await screen.findByText('How do commuters feel at the stop?');
    expect(loadReview).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    expect(await screen.findByText(REVIEW.summary)).toBeTruthy();
    expect(loadReview).toHaveBeenCalledTimes(1);
    expect(loadReview.mock.calls[0][0]).toMatchObject({
      ownerId: 'stu_alex',
      chatId: 'chat-1',
    });
    expect(loadReview.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal);

    fireEvent.click(screen.getByRole('button', { name: 'Close Summary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    const reviewDialog = screen.getByRole('dialog');
    expect(await within(reviewDialog).findByText('Framing')).toBeTruthy();
    expect(within(reviewDialog).getByText('Names the commuter problem clearly')).toBeTruthy();
    expect(within(reviewDialog).getByText('Concept generation')).toBeTruthy();
    expect(loadReview).toHaveBeenCalledTimes(1);
  });

  it('keeps the transcript mounted and its scroll position while the panel is open', async () => {
    renderReader();
    await screen.findByText('How do commuters feel at the stop?');
    const viewport = screen.getByRole('log', { name: 'Transcript' });
    viewport.scrollTop = 240;

    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    await screen.findByText(REVIEW.summary);
    expect(screen.getByText('How do commuters feel at the stop?')).toBeTruthy();
    expect(viewport.scrollTop).toBe(240);

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(viewport.scrollTop).toBe(240);
  });

  it('closes with Escape or the close button and restores focus to the opener', async () => {
    renderReader();
    await screen.findByText('How do commuters feel at the stop?');
    const summaryButton = screen.getByRole('button', { name: 'Summary' });

    fireEvent.click(summaryButton);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.getAttribute('data-variant')).toBe('panel');
    expect(dialog.getAttribute('aria-modal')).toBe('false');
    expect(summaryButton.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(summaryButton);

    const reviewButton = screen.getByRole('button', { name: 'Review' });
    fireEvent.click(reviewButton);
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Close Review' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(reviewButton);
  });

  it('uses a dismissible side panel on desktop and a modal sheet on mobile', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      renderReader();
      await screen.findByText('How do commuters feel at the stop?');
      fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
      const sheet = await screen.findByRole('dialog');
      expect(sheet.getAttribute('aria-modal')).toBe('true');
      expect(sheet.getAttribute('data-variant')).toBe('sheet');
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('shows an explicit empty state when the stored summary or review is absent', async () => {
    renderReader({}, vi.fn(async () => NEWEST_PAGE), vi.fn(async () => ({
      summary: '',
      conclusion: '',
      strength_sections: [],
      improvement_sections: [],
      stage_reviews: {},
      has_personalized_assessment: false,
    })));

    await screen.findByText('How do commuters feel at the stop?');
    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    expect(await screen.findByText('No summary saved for this chat.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close Summary' }));

    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('No review saved for this chat.')).toBeTruthy();
  });

  it('keeps review load failures inside the panel and retries them independently', async () => {
    const loadMessages = vi.fn(async () => NEWEST_PAGE);
    const loadReview = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(REVIEW);
    renderReader({}, loadMessages, loadReview);
    await screen.findByText('How do commuters feel at the stop?');

    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    expect(await screen.findByText("Couldn't load the saved review.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry review' }));

    expect(await screen.findByText(REVIEW.summary)).toBeTruthy();
    expect(loadReview).toHaveBeenCalledTimes(2);
    expect(loadMessages).toHaveBeenCalledTimes(1);
  });
});

describe('notebook review overlay', () => {
  it('presents only the notebook-scoped saved review it is given', async () => {
    render(
      <NotebookReviewOverlay
        open
        notebookTitle="Bus stop"
        state={{ status: 'ready', review: { ...REVIEW, summary: 'Notebook-level saved review.' } }}
        onClose={() => {}}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Notebook review' });
    expect(within(dialog).getByText('Notebook · Bus stop')).toBeTruthy();
    expect(within(dialog).getByText('Notebook-scoped saved review')).toBeTruthy();
    expect(within(dialog).getByText('Notebook-level saved review.')).toBeTruthy();
    expect(within(dialog).queryByText(REVIEW.summary)).toBeNull();
  });

  it('shows an explicit notebook empty state instead of substituting a chat review', async () => {
    render(
      <NotebookReviewOverlay
        open
        notebookTitle="Bus stop"
        state={{ status: 'ready', review: null }}
        onClose={() => {}}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Notebook review' });
    expect(within(dialog).getByText('No notebook review saved.')).toBeTruthy();
    expect(within(dialog).queryByText(REVIEW.summary)).toBeNull();
  });

  it('exposes a scoped retry and closes on Escape', async () => {
    const onClose = vi.fn();
    const onRetry = vi.fn();
    render(
      <NotebookReviewOverlay
        open
        notebookTitle="Bus stop"
        state={{ status: 'error', review: null }}
        onClose={onClose}
        onRetry={onRetry}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry notebook review' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
