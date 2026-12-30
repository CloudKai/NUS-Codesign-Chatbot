/** Stage-aware starter chips above the composer. Chips insert editable scaffolds only. */
import { useId, useState, type ReactNode } from 'react';
import { courseTools, cde2300Suggestion, starterChips } from './coachingContent';
import { courseCodeFromDocument } from './branding';

export function StageStarters({ stageId, disabled, collapsed, setCollapsed, onChoose, followUps }: {
  stageId: string; disabled: boolean; collapsed: boolean; setCollapsed: (value: boolean) => void; onChoose: (text: string) => void; followUps?: ReactNode;
}) {
  const [more, setMore] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsId = useId();
  const chips = starterChips(stageId, courseCodeFromDocument()).slice(0, 3);
  if (courseCodeFromDocument() === 'CDE2300') {
    const suggestion = cde2300Suggestion(stageId);
    const tools = courseTools(stageId, 'CDE2300');
    const primary = tools.find(tool => tool.label === suggestion?.label);
    const cue = suggestion?.cue ?? (stageId === 'concept_generation'
      ? 'Explore different ways to answer your How Might We.' : undefined);
    if (!cue) return null;
    return <section className="stage-starters stage-suggestion" aria-label="Suggestions for this stage">
      <p className="supporting">{cue}</p>
      <div className="stage-suggestion-actions">
        {primary && suggestion && <button type="button" disabled={disabled} onClick={() => onChoose(primary.text)}>{suggestion.action}</button>}
        <button type="button" className="stage-tools-toggle" aria-expanded={toolsOpen} aria-controls={toolsId} onClick={() => setToolsOpen(value => !value)}>More tools</button>
      </div>
      <div id={toolsId} className="stage-suggestion-tools" hidden={!toolsOpen}>
        {tools.filter(tool => tool !== primary).slice(0, primary ? 3 : tools.length).map(tool => <button type="button" key={tool.label} disabled={disabled} onClick={() => onChoose(tool.text)}>{tool.label}</button>)}
        {followUps}
      </div>
    </section>;
  }
  if (collapsed) return <div className="stage-starters collapsed">
    <button className="starter-toggle-visible" onClick={() => setCollapsed(false)}>Show suggestions</button>
  </div>;
  return <section className={`stage-starters ${more ? 'more' : ''}`} aria-label="Suggestions for this stage">
    <div className="stage-chips">
      {chips.map((chip, index) => <button key={chip.label} className={index > 0 ? 'extra-chip' : undefined} disabled={disabled} onClick={() => onChoose(chip.text)}>{chip.label}</button>)}
    </div>
    <button className="chips-more" aria-expanded={more} onClick={() => setMore(value => !value)}>{more ? 'Fewer' : 'More'}</button>
    <button className="chips-hide" onClick={() => setCollapsed(true)}>Hide</button>
  </section>;
}
