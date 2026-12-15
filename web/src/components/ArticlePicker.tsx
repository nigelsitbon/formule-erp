import React from 'react';
import { createPortal } from 'react-dom';
import { Badge } from '../design-system/Formule.jsx';
import { api } from '../api';
import { kindLabel, kindTone } from '../kinds';

// Choix d'un article dans un catalogue de milliers de références : on tape un bout de code ou de nom,
// le serveur renvoie les meilleures correspondances. Flèches + Entrée, ou clic. « Créer » en bas de liste.
export interface ArticleHit { sku: string; legacy_ref?: string | null; name: string; kind: string; unit?: string; has_bom?: boolean; extra?: React.ReactNode }

export function ArticlePicker({ value, onChange, onPick, onCreate, kinds, search, placeholder, ariaLabel, className, inputRef, onEnter, label }: {
  value: string; onChange: (v: string) => void; onPick: (hit: ArticleHit) => void; onCreate?: (text: string) => void;
  kinds?: string[]; search?: (q: string) => Promise<ArticleHit[]>; placeholder?: string; ariaLabel?: string; className?: string;
  inputRef?: (el: HTMLInputElement | null) => void; onEnter?: () => void; label?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [hits, setHits] = React.useState<ArticleHit[]>([]);
  const [active, setActive] = React.useState(0);
  const [pos, setPos] = React.useState<{ left: number; top: number; width: number } | null>(null);
  const box = React.useRef<HTMLInputElement | null>(null);
  const id = React.useId();

  React.useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      const run = search ?? ((q: string) => api<ArticleHit[]>(`/products/search?q=${encodeURIComponent(q)}${kinds ? `&kinds=${kinds.join(',')}` : ''}`));
      run(value.trim()).then((r) => { setHits(r); setActive(0); }).catch(() => setHits([]));
    }, 120);
    return () => clearTimeout(t);
  }, [value, open, kinds?.join(',')]);

  const place = () => {
    const r = box.current?.getBoundingClientRect();
    if (r) setPos({ left: r.left, top: r.bottom + 4, width: Math.max(r.width, 420) });
  };
  React.useEffect(() => {
    if (!open) return;
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open]);

  const exact = hits.some((h) => h.sku.toLowerCase() === value.trim().toLowerCase());
  const options = [...hits.map((h) => ({ hit: h })), ...(onCreate && value.trim() && !exact ? [{ create: value.trim() }] : [])] as ({ hit: ArticleHit } | { create: string })[];

  function choose(i: number) {
    const o = options[i];
    if (!o) return;
    setOpen(false);
    if ('hit' in o) onPick(o.hit); else onCreate!(o.create);
  }

  const input = (
    <input ref={(el) => { box.current = el; inputRef?.(el); }} id={`${id}-in`} className={className ?? (label ? undefined : 'app-cell app-mono')} value={value} placeholder={placeholder}
      role="combobox" aria-expanded={open} aria-controls={id} aria-autocomplete="list" aria-label={ariaLabel} autoComplete="off"
      onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
      onChange={(e) => { onChange(e.target.value); setOpen(true); }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, options.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
        else if (e.key === 'Escape') setOpen(false);
        else if (e.key === 'Enter') {
          e.preventDefault();
          if (open && options.length && value.trim()) choose(active);
          else onEnter?.();
        }
      }} />
  );

  return (
    <>
      {label ? <div className="fm-field"><label className="fm-field__label" htmlFor={`${id}-in`}>{label}</label><div className="fm-input fm-input--md">{input}</div></div> : input}
      {open && pos && options.length > 0 && createPortal(
        <ul id={id} role="listbox" className="app-picker" style={{ left: pos.left, top: pos.top, width: pos.width }} onMouseDown={(e) => e.preventDefault()}>
          {options.map((o, i) => (
            <li key={'hit' in o ? o.hit.sku : '__create'} role="option" aria-selected={i === active}
              className={`app-picker__item${i === active ? ' is-active' : ''}${'create' in o ? ' is-create' : ''}`}
              onMouseEnter={() => setActive(i)} onClick={() => choose(i)}>
              {'hit' in o ? <>
                <span className="app-mono app-picker__code">{o.hit.sku}</span>
                <span className="app-picker__name">{o.hit.name}{o.hit.legacy_ref && <span className="app-muted app-small"> · anc. {o.hit.legacy_ref}</span>}</span>
                {o.hit.extra}
                <Badge tone={kindTone(o.hit.kind)}>{kindLabel(o.hit.kind)}</Badge>
              </> : <span>+ Créer l'article « {o.create} »</span>}
            </li>
          ))}
        </ul>, document.body)}
    </>
  );
}
