/** Read-only lane × stage Thinking map: what each chat saved, and where lanes meet.
 *
 * It is a summary, not an editor: cards mirror saved contributions (bounded per
 * stage) and lane colour carries identity. Nothing here writes, gates or
 * interprets stage state, and an empty notebook shows guidance only.
 */
import { useEffect, useRef, useState } from 'react';
import type { ThinkingMap } from './api';
import { readThinkingMap } from './api/client';
import { Icon } from './Icon';

const STAGE_LABELS: Record<string, string> = {
  problem_identification: 'Problem identification',
  concept_generation: 'Concept generation',
  design_specification: 'Design specification',
  deep_analysis: 'Ethics & critical thinking',
  reflection: 'Reflection',
};
const STAGE_ORDER = Object.keys(STAGE_LABELS);
const KIND_LABELS: Record<string, string> = {
  problem: 'Problem', stakeholder: 'Stakeholder', need: 'User need', evidence: 'Evidence',
  assumption: 'Assumption', constraint: 'Constraint', concept: 'Concept',
  specification: 'Specification', ethics: 'Ethics', evaluation: 'Evaluation',
  reflection: 'Reflection', note: 'Note',
};

/** Render the notebook's saved chat work as lanes against the five stages. */
export function ThinkingMapView({ threadId, onOpenMap, onOpenChat }: {
  threadId: string; onOpenMap?: () => void; onOpenChat?: (chatId: string, messageId?: string) => void;
}) {
  const [map, setMap] = useState<ThinkingMap | null>(null);
  const [failed, setFailed] = useState(false);
  const controller = useRef(new AbortController());

  useEffect(() => {
    controller.current.abort();
    controller.current = new AbortController();
    setFailed(false);
    const request = controller.current;
    readThinkingMap(threadId, request.signal)
      .then(value => { if (!request.signal.aborted) setMap(Array.isArray(value?.lanes) ? value : null); })
      .catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [threadId]);

  if (failed) return null;
  if (!map || map.thread_id !== threadId || !map.lanes.length) {
    return <section className="thinking-map" aria-label="Thinking map">
      <header className="thinking-map-head">
        <div>
          <h2>Thinking map</h2>
          <p className="supporting">
            Chats become lanes here once they hold saved stage work.
          </p>
        </div>
      </header>
    </section>;
  }

  const laneById = new Map(map.lanes.map(lane => [lane.chat_id, lane.chat_title]));
  const summaries = map.links.map(link =>
    `${laneById.get(link.from_chat) ?? 'Chat'} shares ${(STAGE_LABELS[link.stage] ?? link.stage).toLowerCase()} with ${laneById.get(link.to_chat) ?? 'another chat'}`);

  return <section className="thinking-map" aria-label="Thinking map">
    <header className="thinking-map-head">
      <div>
        <h2>Thinking map</h2>
        <p className="supporting">
          {map.lanes.length} {map.lanes.length === 1 ? 'chat' : 'chats'} · {map.node_count}{' '}
          {map.node_count === 1 ? 'note' : 'notes'} · {map.links.length}{' '}
          {map.links.length === 1 ? 'link' : 'links'}
        </p>
      </div>
      {onOpenMap ? <button onClick={onOpenMap}>Open map</button> : null}
    </header>
    <ul className="thinking-map-legend">
      {map.lanes.map((lane, index) => <li key={lane.chat_id} data-lane={(index % 3) + 1}>
        <span className="thinking-map-lane-dot" aria-hidden="true"/>{lane.chat_title}
      </li>)}
    </ul>
    <div className="thinking-map-body">
      <div className="thinking-map-grid">
        <div className="thinking-map-ruler" aria-hidden="true">
          <span/>
          {STAGE_ORDER.map(stage => <span key={stage}>{STAGE_LABELS[stage]}</span>)}
        </div>
        {map.lanes.map((lane, index) => <div className="thinking-map-lane" key={lane.chat_id}
          data-lane={(index % 3) + 1}>
          <div className="thinking-map-lane-title">
            <strong>{lane.chat_title}</strong>
            <span>{lane.node_count} {lane.node_count === 1 ? 'note' : 'notes'} · reaches{' '}
              {(STAGE_LABELS[lane.reaches] ?? lane.reaches).toLowerCase()}</span>
          </div>
          {STAGE_ORDER.map(stage => {
            const column = lane.columns.find(entry => entry.stage === stage);
            return <div className="thinking-map-cell" key={stage}>
              {column?.cards.map((card, cardIndex) => <div className="thinking-map-card"
                key={`${stage}-${cardIndex}`}>
                <span className={`canvas-card-dot kind-${card.kind}`} aria-hidden="true"/>
                <div>
                  <span className="thinking-map-kind">{KIND_LABELS[card.kind] ?? card.kind}</span>
                  <p>{card.title}</p>
                  <span className="thinking-map-source">({lane.chat_title})</span>
                  {onOpenChat ? <button type="button" className="thinking-map-open-note"
                    aria-label={`${card.message_id ? 'Go to message' : 'Open chat'}: ${card.title}`}
                    onClick={() => onOpenChat(lane.chat_id, card.message_id ?? undefined)}>
                    {card.message_id ? 'Go to' : 'Open chat'} <Icon name="chevronRight"/>
                  </button> : null}
                </div>
              </div>)}
            </div>;
          })}
        </div>)}
      </div>
      <p className="thinking-map-links">
        {summaries.length
          ? summaries.join(' · ')
          : 'Each lane is one chat. Stages fill in as you write; lanes never merge on their own.'}
      </p>
    </div>
  </section>;
}
