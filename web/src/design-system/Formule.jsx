/* Formule — composants React. Les valeurs viennent de tokens.css ; les classes, de formule.css.
   Icônes : tracés Lucide, licence ISC, © Lucide Contributors. */
import React from 'react';
import ICONS from './icons.json';


const cx = (...parts) => parts.filter(Boolean).join(' ');
let uid = 0;
const useId = (given) => {
  const ref = React.useRef(null);
  if (ref.current === null) ref.current = 'fm-' + ++uid;
  return given || ref.current;
};

/* Icônes : tracés Lucide (licence ISC), trait 1.75, couleur héritée. */
export function Icon({ name, size = 20, strokeWidth = 1.75, label, className, ...rest }) {
  const shapes = ICONS[name];
  if (!shapes) return null;
  return (
    <svg
      {...rest}
      className={cx('fm-icon', className)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {shapes.map(([tag, attrs], i) => React.createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}
Icon.names = Object.keys(ICONS);

export function Button({ variant = 'secondary', size = 'md', block = false, icon, iconRight, className, children, type = 'button', ...rest }) {
  const iconSize = size === 'sm' ? 16 : 20;
  return (
    <button {...rest} type={type} className={cx('fm-btn', 'fm-btn--' + variant, 'fm-btn--' + size, block && 'fm-btn--block', className)}>
      {icon ? <Icon name={icon} size={iconSize} /> : null}
      {children}
      {iconRight ? <Icon name={iconRight} size={iconSize} /> : null}
    </button>
  );
}

export function IconButton({ icon, label, variant = 'soft', size = 'md', dot = false, className, type = 'button', ...rest }) {
  return (
    <button
      {...rest}
      type={type}
      aria-label={label}
      title={label}
      className={cx('fm-iconbtn', 'fm-iconbtn--' + variant, 'fm-iconbtn--' + size, className)}
    >
      <Icon name={icon} size={size === 'sm' ? 16 : 20} />
      {dot ? <span className="fm-iconbtn__dot" aria-hidden="true" /> : null}
    </button>
  );
}

export function Tabs({ items = [], value, defaultValue, onChange, tone = 'surface', label, className, ...rest }) {
  const [inner, setInner] = React.useState(defaultValue !== undefined ? defaultValue : (items[0] && items[0].id));
  const current = value !== undefined ? value : inner;
  const refs = React.useRef({});
  const select = (id) => {
    if (value === undefined) setInner(id);
    if (onChange) onChange(id);
  };
  const onKeyDown = (e) => {
    const i = items.findIndex((it) => it.id === current);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % items.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    select(items[next].id);
    const el = refs.current[items[next].id];
    if (el) el.focus();
  };
  return (
    <div {...rest} role="tablist" aria-label={label} className={cx('fm-tabs', 'fm-tabs--' + tone, className)} onKeyDown={onKeyDown}>
      {items.map((it) => {
        const selected = it.id === current;
        return (
          <button
            key={it.id}
            ref={(el) => { refs.current[it.id] = el; }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={cx('fm-tab', selected && 'is-selected')}
            onClick={() => select(it.id)}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

export function Badge({ tone = 'neutral', variant = 'soft', trend, className, children, ...rest }) {
  return (
    <span {...rest} className={cx('fm-badge', 'fm-badge--' + variant, 'fm-badge--' + tone, className)}>
      {variant === 'dot' ? <span className="fm-badge__dot" aria-hidden="true" /> : null}
      {trend === 'up' ? <Icon name="arrow-up" size={14} strokeWidth={2} label="En hausse" /> : null}
      {trend === 'down' ? <Icon name="arrow-down" size={14} strokeWidth={2} label="En baisse" /> : null}
      <span className="fm-badge__label">{children}</span>
    </span>
  );
}

export function Card({ tone = 'surface', title, description, action, as: Tag = 'section', className, children, ...rest }) {
  const hasHead = title || description || action;
  return (
    <Tag {...rest} className={cx('fm-card', 'fm-card--' + tone, className)}>
      {hasHead ? (
        <header className="fm-card__head">
          <div className="fm-card__titles">
            {title ? <h3 className="fm-card__title">{title}</h3> : null}
            {description ? <p className="fm-card__desc">{description}</p> : null}
          </div>
          {action ? <div className="fm-card__action">{action}</div> : null}
        </header>
      ) : null}
      {children}
    </Tag>
  );
}

export function Stat({ label, value, unit, delta, deltaDirection, deltaTone, hint, icon, tone = 'sunken', className, ...rest }) {
  const autoTone = deltaDirection === 'down' ? 'negative' : 'positive';
  const badgeTone = tone === 'deep' ? 'inverse' : deltaTone || autoTone;
  return (
    <div {...rest} className={cx('fm-stat', 'fm-stat--' + tone, className)}>
      <div className="fm-stat__top">
        <span className="fm-stat__label">{label}</span>
        {icon ? <span className="fm-stat__icon"><Icon name={icon} size={20} /></span> : null}
      </div>
      <div className="fm-stat__value">
        {value}
        {unit ? <span className="fm-stat__unit">{unit}</span> : null}
      </div>
      {delta || hint ? (
        <div className="fm-stat__foot">
          {delta ? <Badge tone={badgeTone} trend={deltaDirection}>{delta}</Badge> : null}
          {hint ? <span className="fm-stat__hint">{hint}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export function Input({ label, hint, error, icon, size = 'md', id, className, ...rest }) {
  const fieldId = useId(id);
  const noteId = fieldId + '-note';
  const note = error || hint;
  return (
    <div className={cx('fm-field', error && 'is-invalid', className)}>
      {label ? <label className="fm-field__label" htmlFor={fieldId}>{label}</label> : null}
      <div className={cx('fm-input', 'fm-input--' + size)}>
        {icon ? <Icon name={icon} size={20} /> : null}
        <input {...rest} id={fieldId} aria-invalid={error ? true : undefined} aria-describedby={note ? noteId : undefined} />
      </div>
      {note ? (
        <p id={noteId} className="fm-field__note">
          {error ? <Icon name="circle-alert" size={16} /> : null}
          <span>{note}</span>
        </p>
      ) : null}
    </div>
  );
}

export function Checkbox({ label, className, id, ...rest }) {
  const fieldId = useId(id);
  return (
    <label className={cx('fm-check', className)} htmlFor={fieldId}>
      <input {...rest} id={fieldId} type="checkbox" />
      <span className="fm-check__box" aria-hidden="true"><Icon name="check" size={14} strokeWidth={2.5} /></span>
      {label ? <span className="fm-check__label">{label}</span> : null}
    </label>
  );
}

export function Progress({ value = 0, max = 100, label, valueLabel, tone = 'accent', className, ...rest }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const labelId = useId();
  return (
    <div {...rest} className={cx('fm-progress', 'fm-progress--' + tone, className)}>
      {label || valueLabel ? (
        <div className="fm-progress__head">
          {label ? <span id={labelId} className="fm-progress__label">{label}</span> : null}
          {valueLabel ? <span className="fm-progress__value">{valueLabel}</span> : null}
        </div>
      ) : null}
      <div
        className="fm-progress__track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueLabel}
        aria-labelledby={label ? labelId : undefined}
      >
        <div className="fm-progress__bar" style={{ width: pct + '%' }} />
      </div>
    </div>
  );
}

const sortRows = (rows, col, direction) => {
  const get = col.sortValue || ((r) => r[col.key]);
  const out = rows.slice().sort((x, y) => {
    const a = get(x);
    const b = get(y);
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), 'fr', { numeric: true, sensitivity: 'base' });
  });
  return direction === 'desc' ? out.reverse() : out;
};

export function Table({
  columns = [], rows = [], rowKey = 'id', caption,
  selectable = false, selected, defaultSelected = [], onSelectedChange,
  sort, defaultSort = null, onSortChange,
  actions, toolbar, bulkActions, footer, empty,
  loading = false, density = 'comfortable', responsive = 'stack', maxHeight,
  className, ...rest
}) {
  const [innerSel, setInnerSel] = React.useState(defaultSelected);
  const [innerSort, setInnerSort] = React.useState(defaultSort);
  const sel = selected !== undefined ? selected : innerSel;
  const activeSort = sort !== undefined ? sort : innerSort;
  const keyOf = (row) => (typeof rowKey === 'function' ? rowKey(row) : row[rowKey]);
  const update = (next) => {
    if (selected === undefined) setInnerSel(next);
    if (onSelectedChange) onSelectedChange(next);
  };
  const toggleSort = (col) => {
    const next = { key: col.key, direction: activeSort && activeSort.key === col.key && activeSort.direction === 'asc' ? 'desc' : 'asc' };
    if (sort === undefined) setInnerSort(next);
    if (onSortChange) onSortChange(next);
  };
  const sortCol = activeSort ? columns.find((c) => c.key === activeSort.key) : null;
  const shown = sortCol && sort === undefined ? sortRows(rows, sortCol, activeSort.direction) : rows;
  const primary = (columns.find((c) => c.primary) || columns[0] || {}).key;
  const allKeys = shown.map(keyOf);
  const allOn = allKeys.length > 0 && allKeys.every((k) => sel.includes(k));
  const cellClass = (col) => cx(col.align === 'right' && 'is-right', col.mono && 'is-mono', col.key === primary && 'is-primary');
  const span = columns.length + (selectable ? 1 : 0) + (actions ? 1 : 0);
  const showBulk = selectable && bulkActions && sel.length > 0;
  return (
    <div {...rest} className={cx('fm-table', 'fm-table--' + density, 'fm-table--' + responsive, !loading && shown.length === 0 && 'is-empty', className)}>
      {showBulk ? (
        <div className="fm-table__bulk" role="status">
          <span className="fm-table__bulkcount">{sel.length} sélectionné{sel.length > 1 ? 's' : ''}</span>
          <div className="fm-table__bulkactions">{bulkActions(sel)}</div>
          <Button variant="ghost" size="sm" onClick={() => update([])}>Tout désélectionner</Button>
        </div>
      ) : toolbar ? (
        <div className="fm-table__toolbar">{toolbar}</div>
      ) : null}
      <div className={cx('fm-table__scroll', maxHeight && 'is-sticky')} style={maxHeight ? { maxHeight } : undefined}>
        <table aria-busy={loading || undefined}>
          {caption ? <caption className="fm-sr">{caption}</caption> : null}
          <thead>
            <tr>
              {selectable ? (
                <th scope="col" className="fm-table__check">
                  <Checkbox aria-label="Tout sélectionner" checked={allOn} onChange={() => update(allOn ? [] : allKeys)} />
                </th>
              ) : null}
              {columns.map((col) => {
                const on = activeSort && activeSort.key === col.key;
                return (
                  <th key={col.key} scope="col" className={cellClass(col)} style={col.width ? { width: col.width } : undefined} aria-sort={on ? (activeSort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
                    {col.sortable ? (
                      <button type="button" className="fm-table__sort" onClick={() => toggleSort(col)}>
                        <span>{col.label}</span>
                        <Icon name={on ? (activeSort.direction === 'asc' ? 'arrow-up' : 'arrow-down') : 'chevrons-up-down'} size={16} />
                      </button>
                    ) : col.label}
                  </th>
                );
              })}
              {actions ? <th scope="col" className="fm-table__actions"><span className="fm-sr">Actions</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {loading ? Array.from({ length: 4 }, (_, i) => (
              <tr key={'l' + i} aria-hidden="true">
                {selectable ? <td className="fm-table__check" /> : null}
                {columns.map((col, j) => (
                  <td key={col.key} className={cellClass(col)}><Skeleton width={col.key === primary ? '70%' : j % 2 ? '50%' : '40%'} /></td>
                ))}
                {actions ? <td className="fm-table__actions" /> : null}
              </tr>
            )) : shown.map((row) => {
              const k = keyOf(row);
              const on = sel.includes(k);
              return (
                <tr key={k} className={cx(on && 'is-selected')}>
                  {selectable ? (
                    <td className="fm-table__check">
                      <Checkbox aria-label={'Sélectionner ' + k} checked={on} onChange={() => update(on ? sel.filter((x) => x !== k) : sel.concat(k))} />
                    </td>
                  ) : null}
                  {columns.map((col) => (
                    <td key={col.key} className={cellClass(col)} data-label={typeof col.label === 'string' ? col.label : undefined}>
                      {col.render ? col.render(row) : row[col.key]}
                    </td>
                  ))}
                  {actions ? <td className="fm-table__actions">{actions(row)}</td> : null}
                </tr>
              );
            })}
            {!loading && shown.length === 0 ? (
              <tr className="fm-table__emptyrow">
                <td colSpan={span}>{empty || <EmptyState title="Aucun résultat" description="Modifiez la recherche ou retirez un filtre." />}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {footer ? <div className="fm-table__footer">{footer}</div> : null}
    </div>
  );
}

export function Avatar({ name = '', src, size = 'md', className, ...rest }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('');
  return (
    <span {...rest} className={cx('fm-avatar', 'fm-avatar--' + size, className)} role="img" aria-label={name || undefined}>
      {src ? <img src={src} alt="" /> : <span aria-hidden="true">{initials}</span>}
    </span>
  );
}

/* ---------- Champs ---------- */

function FieldShell({ fieldId, label, hint, error, className, children }) {
  const note = error || hint;
  return (
    <div className={cx('fm-field', error && 'is-invalid', className)}>
      {label ? <label className="fm-field__label" htmlFor={fieldId}>{label}</label> : null}
      {children}
      {note ? (
        <p id={fieldId + '-note'} className="fm-field__note">
          {error ? <Icon name="circle-alert" size={16} /> : null}
          <span>{note}</span>
        </p>
      ) : null}
    </div>
  );
}

export function Textarea({ label, hint, error, rows = 4, id, className, ...rest }) {
  const fieldId = useId(id);
  return (
    <FieldShell fieldId={fieldId} label={label} hint={hint} error={error} className={className}>
      <div className="fm-input fm-input--area">
        <textarea {...rest} id={fieldId} rows={rows} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? fieldId + '-note' : undefined} />
      </div>
    </FieldShell>
  );
}

export function Select({ label, hint, error, options = [], placeholder, size = 'md', id, className, children, ...rest }) {
  const fieldId = useId(id);
  const extra = placeholder && rest.value === undefined && rest.defaultValue === undefined ? { defaultValue: '' } : {};
  return (
    <FieldShell fieldId={fieldId} label={label} hint={hint} error={error} className={className}>
      <div className={cx('fm-input', 'fm-input--select', 'fm-input--' + size)}>
        <select {...extra} {...rest} id={fieldId} aria-invalid={error ? true : undefined} aria-describedby={error || hint ? fieldId + '-note' : undefined}>
          {placeholder ? <option value="" disabled>{placeholder}</option> : null}
          {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
          {children}
        </select>
        <Icon name="chevron-down" size={20} />
      </div>
    </FieldShell>
  );
}

export function RadioGroup({ label, name, options = [], value, defaultValue, onChange, orientation = 'vertical', className, ...rest }) {
  const groupName = useId(name);
  const [inner, setInner] = React.useState(defaultValue);
  const current = value !== undefined ? value : inner;
  const pick = (v) => {
    if (value === undefined) setInner(v);
    if (onChange) onChange(v);
  };
  return (
    <fieldset {...rest} className={cx('fm-radios', 'fm-radios--' + orientation, className)}>
      {label ? <legend className="fm-field__label">{label}</legend> : null}
      <div className="fm-radios__list">
        {options.map((o) => (
          <label key={o.value} className="fm-radio">
            <input type="radio" name={groupName} value={o.value} checked={current === o.value} disabled={o.disabled} onChange={() => pick(o.value)} />
            <span className="fm-radio__mark" aria-hidden="true" />
            <span className="fm-radio__text">
              <span className="fm-radio__label">{o.label}</span>
              {o.hint ? <span className="fm-radio__hint">{o.hint}</span> : null}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Switch({ label, hint, className, id, ...rest }) {
  const fieldId = useId(id);
  return (
    <label className={cx('fm-switch', className)} htmlFor={fieldId}>
      <input {...rest} id={fieldId} type="checkbox" role="switch" />
      <span className="fm-switch__track" aria-hidden="true"><span className="fm-switch__thumb" /></span>
      {label ? (
        <span className="fm-switch__text">
          <span className="fm-switch__label">{label}</span>
          {hint ? <span className="fm-switch__hint">{hint}</span> : null}
        </span>
      ) : null}
    </label>
  );
}

export function FileUpload({ title = 'Déposez vos fichiers ici', description = 'ou parcourez votre ordinateur', hint, accept, multiple = true, onFiles, id, className, ...rest }) {
  const fieldId = useId(id);
  const [over, setOver] = React.useState(false);
  const send = (list) => { if (onFiles && list && list.length) onFiles(Array.from(list)); };
  return (
    <label
      {...rest}
      htmlFor={fieldId}
      className={cx('fm-drop', over && 'is-over', className)}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); send(e.dataTransfer.files); }}
    >
      <Icon name="cloud-upload" size={24} />
      <span className="fm-drop__title">{title}</span>
      <span className="fm-drop__desc">{description}</span>
      {hint ? <span className="fm-drop__hint">{hint}</span> : null}
      <input id={fieldId} className="fm-sr" type="file" accept={accept} multiple={multiple} onChange={(e) => send(e.target.files)} />
    </label>
  );
}

export function Tag({ icon, onRemove, removeLabel = 'Retirer', className, children, ...rest }) {
  return (
    <span {...rest} className={cx('fm-tag', className)}>
      {icon ? <Icon name={icon} size={16} /> : null}
      <span>{children}</span>
      {onRemove ? (
        <button type="button" className="fm-tag__remove" aria-label={removeLabel} onClick={onRemove}>
          <Icon name="x" size={14} strokeWidth={2} />
        </button>
      ) : null}
    </span>
  );
}

/* ---------- Actions et navigation ---------- */

export function Link({ external = false, className, children, ...rest }) {
  const extra = external ? { target: '_blank', rel: 'noopener noreferrer' } : {};
  return (
    <a {...extra} {...rest} className={cx('fm-link', className)}>
      {children}
      {external ? <Icon name="external-link" size={16} label="Nouvel onglet" /> : null}
    </a>
  );
}

export function Menu({ label, icon, variant, size, items = [], onSelect, align = 'start', defaultOpen = false, className, ...rest }) {
  const [open, setOpen] = React.useState(defaultOpen);
  const root = React.useRef(null);
  const trigger = React.useRef(null);
  const list = React.useRef(null);
  React.useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (root.current && !root.current.contains(e.target)) setOpen(false); };
    const scrolled = (e) => { if (list.current && !list.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', away);
    window.addEventListener('scroll', scrolled, true);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('scroll', scrolled, true); };
  }, [open]);
  /* La liste est en position fixe pour ne pas être rognée par un conteneur défilant : on la place sous le déclencheur. */
  React.useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el || !trigger.current) return;
    el.style.top = '0px';
    el.style.left = '0px';
    const o = el.getBoundingClientRect();
    const t = trigger.current.getBoundingClientRect();
    let top = t.bottom + 8;
    if (top + o.height > window.innerHeight - 8 && t.top - 8 - o.height > 0) top = t.top - 8 - o.height;
    let left = align === 'end' ? t.right - o.width : t.left;
    left = Math.max(8, Math.min(left, window.innerWidth - o.width - 8));
    el.style.top = top - o.top + 'px';
    el.style.left = left - o.left + 'px';
  }, [open, align]);
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { setOpen(false); if (trigger.current) trigger.current.focus(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const nodes = Array.from(root.current.querySelectorAll('[role="menuitem"]:not(:disabled)'));
    if (!nodes.length) return;
    e.preventDefault();
    const i = nodes.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % nodes.length : (i - 1 + nodes.length) % nodes.length;
    nodes[next].focus();
  };
  const shared = { ref: trigger, 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setOpen(!open) };
  return (
    <div {...rest} ref={root} className={cx('fm-menu', className)} onKeyDown={onKeyDown}>
      {label && !icon ? (
        <button {...shared} type="button" className={cx('fm-btn', 'fm-btn--' + (variant || 'secondary'), 'fm-btn--' + (size || 'md'))}>
          {label}
          <Icon name="chevron-down" size={size === 'sm' ? 16 : 20} />
        </button>
      ) : (
        <button {...shared} type="button" aria-label={label} title={label} className={cx('fm-iconbtn', 'fm-iconbtn--' + (variant || 'ghost'), 'fm-iconbtn--' + (size || 'md'))}>
          <Icon name={icon || 'ellipsis'} size={size === 'sm' ? 16 : 20} />
        </button>
      )}
      {open ? (
        <div ref={list} className="fm-menu__list" role="menu">
          {items.map((it, i) => it.separator ? (
            <div key={'s' + i} className="fm-menu__sep" role="separator" />
          ) : (
            <button
              key={it.id}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              className={cx('fm-menu__item', it.danger && 'is-danger')}
              onClick={() => { setOpen(false); if (onSelect) onSelect(it.id); }}
            >
              {it.icon ? <Icon name={it.icon} size={20} /> : null}
              <span>{it.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function Sidebar({ brand, brandShort, items = [], value, defaultValue, onChange, collapsed = false, footer, label = 'Navigation principale', className, ...rest }) {
  const short = brandShort !== undefined ? brandShort : typeof brand === 'string' ? brand.charAt(0) : brand;
  const first = items.find((it) => !it.heading);
  const [inner, setInner] = React.useState(defaultValue ?? (first && first.id));
  const current = value !== undefined ? value : inner;
  const select = (id) => {
    if (value === undefined) setInner(id);
    if (onChange) onChange(id);
  };
  return (
    <nav {...rest} aria-label={label} className={cx('fm-sidebar', collapsed && 'is-collapsed', className)}>
      {brand ? (
        <div className="fm-sidebar__brand">
          <span className="fm-sidebar__brandfull">{brand}</span>
          <span className="fm-sidebar__brandshort" aria-hidden="true">{short}</span>
        </div>
      ) : null}
      <ul className="fm-sidebar__list">
        {items.map((it, i) => it.heading ? (
          <li key={'h' + i} className="fm-sidebar__heading">{it.heading}</li>
        ) : (
          <li key={it.id}>
            <button
              type="button"
              className={cx('fm-sidebar__item', it.id === current && 'is-active')}
              aria-current={it.id === current ? 'page' : undefined}
              aria-label={it.count !== undefined ? it.label + ', ' + it.count : it.label}
              title={it.label}
              onClick={() => select(it.id)}
            >
              {it.icon ? <Icon name={it.icon} size={20} /> : null}
              <span className="fm-sidebar__label">{it.label}</span>
              {it.count !== undefined ? <span className="fm-sidebar__count">{it.count}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      {footer ? <div className="fm-sidebar__footer">{footer}</div> : null}
    </nav>
  );
}

export function Breadcrumb({ items = [], label = 'Fil d’Ariane', className, ...rest }) {
  return (
    <nav {...rest} aria-label={label} className={cx('fm-breadcrumb', className)}>
      <ol>
        {items.map((it, i) => {
          const last = i === items.length - 1;
          return (
            <li key={i}>
              {last ? <span aria-current="page">{it.label}</span> : <a href={it.href || '#'} onClick={it.onClick}>{it.label}</a>}
              {last ? null : <Icon name="chevron-right" size={16} />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function Pagination({ page, defaultPage = 1, pageCount = 1, onChange, label = 'Pagination', className, ...rest }) {
  const [inner, setInner] = React.useState(defaultPage);
  const current = page !== undefined ? page : inner;
  const go = (p) => {
    if (p < 1 || p > pageCount || p === current) return;
    if (page === undefined) setInner(p);
    if (onChange) onChange(p);
  };
  let pages = [];
  if (pageCount <= 7) {
    for (let p = 1; p <= pageCount; p++) pages.push(p);
  } else {
    const mid = [current - 1, current, current + 1].filter((p) => p > 1 && p < pageCount);
    pages = [1].concat(mid[0] > 2 ? ['a'] : [], mid, mid[mid.length - 1] < pageCount - 1 ? ['b'] : [], [pageCount]);
  }
  return (
    <nav {...rest} aria-label={label} className={cx('fm-pagination', className)}>
      <button type="button" className="fm-page fm-page--nav" aria-label="Page précédente" disabled={current <= 1} onClick={() => go(current - 1)}>
        <Icon name="chevron-left" size={20} />
      </button>
      {pages.map((p) => typeof p === 'string' ? (
        <span key={p} className="fm-page__gap" aria-hidden="true">…</span>
      ) : (
        <button key={p} type="button" className={cx('fm-page', p === current && 'is-current')} aria-current={p === current ? 'page' : undefined} aria-label={'Page ' + p} onClick={() => go(p)}>
          {p}
        </button>
      ))}
      <span className="fm-pagination__count" aria-hidden="true">{current} sur {pageCount}</span>
      <button type="button" className="fm-page fm-page--nav" aria-label="Page suivante" disabled={current >= pageCount} onClick={() => go(current + 1)}>
        <Icon name="chevron-right" size={20} />
      </button>
    </nav>
  );
}

export function Stepper({ steps = [], current = 0, label = 'Étapes', className, ...rest }) {
  return (
    <ol {...rest} aria-label={label} className={cx('fm-stepper', className)}>
      {steps.map((st, i) => {
        const state = i < current ? 'is-done' : i === current ? 'is-current' : '';
        return (
          <li key={st.id || i} className={cx('fm-step', state)} aria-current={i === current ? 'step' : undefined}>
            <span className="fm-step__mark">{i < current ? <Icon name="check" size={16} strokeWidth={2.5} label="Terminé" /> : i + 1}</span>
            <span className="fm-step__text">
              <span className="fm-step__label">{st.label}</span>
              {st.description ? <span className="fm-step__desc">{st.description}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function PageHeader({ title, description, actions, breadcrumb, size = 'title', className, ...rest }) {
  return (
    <header {...rest} className={cx('fm-pagehead', 'fm-pagehead--' + size, className)}>
      {breadcrumb ? <div className="fm-pagehead__crumb">{breadcrumb}</div> : null}
      <div className="fm-pagehead__row">
        <div className="fm-pagehead__titles">
          <h1 className="fm-pagehead__title">{title}</h1>
          {description ? <p className="fm-pagehead__desc">{description}</p> : null}
        </div>
        {actions ? <div className="fm-pagehead__actions">{actions}</div> : null}
      </div>
    </header>
  );
}

/* ---------- Retours ---------- */

const ALERT_ICON = { info: 'info', positive: 'circle-check', warning: 'triangle-alert', negative: 'circle-alert' };

export function Alert({ tone = 'info', title, action, onClose, className, children, ...rest }) {
  return (
    <div {...rest} role={tone === 'negative' ? 'alert' : 'status'} className={cx('fm-alert', 'fm-alert--' + tone, className)}>
      <Icon name={ALERT_ICON[tone] || 'info'} size={20} className="fm-alert__icon" />
      <div className="fm-alert__body">
        {title ? <p className="fm-alert__title">{title}</p> : null}
        {children ? <div className="fm-alert__text">{children}</div> : null}
      </div>
      {action ? <div className="fm-alert__action">{action}</div> : null}
      {onClose ? <IconButton icon="x" label="Fermer" variant="ghost" size="sm" onClick={onClose} /> : null}
    </div>
  );
}

export function Toast({ tone = 'neutral', actionLabel, onAction, onClose, className, children, ...rest }) {
  const icon = tone === 'positive' ? 'circle-check' : tone === 'negative' ? 'circle-alert' : null;
  return (
    <div {...rest} role={tone === 'negative' ? 'alert' : 'status'} className={cx('fm-toast', className)}>
      {icon ? <Icon name={icon} size={20} /> : null}
      <span className="fm-toast__text">{children}</span>
      {actionLabel ? <button type="button" className="fm-toast__action" onClick={onAction}>{actionLabel}</button> : null}
      {onClose ? (
        <button type="button" className="fm-toast__close" aria-label="Fermer" onClick={onClose}>
          <Icon name="x" size={16} strokeWidth={2} />
        </button>
      ) : null}
    </div>
  );
}

export function Tooltip({ content, placement = 'top', open, className, children, ...rest }) {
  const tipId = useId();
  const child = React.isValidElement(children) ? React.cloneElement(children, { 'aria-describedby': tipId }) : children;
  return (
    <span {...rest} className={cx('fm-tooltip', 'fm-tooltip--' + placement, open && 'is-open', className)}>
      {child}
      <span id={tipId} role="tooltip" className="fm-tooltip__bubble">{content}</span>
    </span>
  );
}

export function Spinner({ size = 20, label = 'Chargement', className, ...rest }) {
  return (
    <span {...rest} role="status" aria-label={label} className={cx('fm-spinner', className)} style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
        <circle className="fm-spinner__track" cx="12" cy="12" r="9" strokeWidth="2.5" />
        <path className="fm-spinner__arc" d="M21 12a9 9 0 0 0-9-9" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function Skeleton({ variant = 'text', width, height, lines = 1, className, ...rest }) {
  if (variant === 'text' && lines > 1) {
    return (
      <span {...rest} className={cx('fm-skeleton-stack', className)} aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => (
          <span key={i} className="fm-skeleton fm-skeleton--text" style={{ width: i === lines - 1 ? '60%' : '100%' }} />
        ))}
      </span>
    );
  }
  return <span {...rest} aria-hidden="true" className={cx('fm-skeleton', 'fm-skeleton--' + variant, className)} style={{ width, height }} />;
}

export function EmptyState({ icon, title, description, action, className, ...rest }) {
  return (
    <div {...rest} className={cx('fm-empty', className)}>
      {icon ? <Icon name={icon} size={24} /> : null}
      <p className="fm-empty__title">{title}</p>
      {description ? <p className="fm-empty__desc">{description}</p> : null}
      {action ? <div className="fm-empty__action">{action}</div> : null}
    </div>
  );
}

/* ---------- Conteneurs ---------- */

export function Modal({ open = true, onClose, title, description, footer, size = 'md', className, children, ...rest }) {
  const titleId = useId();
  const box = React.useRef(null);
  React.useEffect(() => {
    if (!open) return undefined;
    if (box.current) box.current.focus();
    const onKey = (e) => { if (e.key === 'Escape' && onClose) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;
  return (
    <div className="fm-modal__scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && onClose) onClose(); }}>
      <div {...rest} ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className={cx('fm-modal', 'fm-modal--' + size, className)}>
        <header className="fm-modal__head">
          <div>
            <h2 id={titleId} className="fm-modal__title">{title}</h2>
            {description ? <p className="fm-modal__desc">{description}</p> : null}
          </div>
          {onClose ? <IconButton icon="x" label="Fermer" variant="ghost" onClick={onClose} /> : null}
        </header>
        {children ? <div className="fm-modal__body">{children}</div> : null}
        {footer ? <footer className="fm-modal__foot">{footer}</footer> : null}
      </div>
    </div>
  );
}

export function Accordion({ items = [], defaultOpen = [], multiple = false, className, ...rest }) {
  const [open, setOpen] = React.useState(defaultOpen);
  const base = useId();
  const toggle = (id) => {
    if (open.includes(id)) setOpen(open.filter((x) => x !== id));
    else setOpen(multiple ? open.concat(id) : [id]);
  };
  return (
    <div {...rest} className={cx('fm-accordion', className)}>
      {items.map((it) => {
        const on = open.includes(it.id);
        const panelId = base + '-' + it.id;
        return (
          <div key={it.id} className={cx('fm-accordion__item', on && 'is-open')}>
            <h3 className="fm-accordion__head">
              <button type="button" className="fm-accordion__trigger" aria-expanded={on} aria-controls={panelId} onClick={() => toggle(it.id)}>
                <span>{it.title}</span>
                <Icon name="chevron-down" size={20} />
              </button>
            </h3>
            <div id={panelId} role="region" className="fm-accordion__panel" hidden={!on}>{it.content}</div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------- Données ---------- */

export function DataList({ items = [], className, ...rest }) {
  return (
    <dl {...rest} className={cx('fm-datalist', className)}>
      {items.map((it, i) => (
        <div key={i} className="fm-datalist__row">
          <dt>{it.label}</dt>
          <dd className={cx(it.mono && 'is-mono')}>{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Timeline({ items = [], className, ...rest }) {
  return (
    <ol {...rest} className={cx('fm-timeline', className)}>
      {items.map((it, i) => (
        <li key={i} className={cx('fm-timeline__item', it.tone && 'fm-timeline__item--' + it.tone)}>
          <span className="fm-timeline__dot" aria-hidden="true" />
          <div className="fm-timeline__body">
            <p className="fm-timeline__title">{it.title}</p>
            {it.meta ? <p className="fm-timeline__meta">{it.meta}</p> : null}
            {it.description ? <p className="fm-timeline__desc">{it.description}</p> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

const niceMax = (m) => {
  if (!(m > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(m)));
  const n = m / p;
  const steps = [1.2, 1.6, 2, 2.4, 3.2, 4, 6, 8, 10];
  return steps.find((x) => n <= x) * p;
};

export function BarChart({ data = [], series = [{ key: 'value', label: '', tone: 'ink' }], stacked = true, height = 220, format, label, className, ...rest }) {
  const fmt = format || ((v) => v.toLocaleString('fr-FR'));
  const totals = data.map((d) => {
    const vals = series.map((s) => Number(d[s.key]) || 0);
    return stacked ? vals.reduce((a, b) => a + b, 0) : Math.max.apply(null, vals);
  });
  const max = niceMax(Math.max.apply(null, totals.concat(0)));
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <figure {...rest} className={cx('fm-chart', className)}>
      {series.length > 1 ? (
        <ul className="fm-chart__legend" aria-hidden="true">
          {series.map((s) => (
            <li key={s.key}><span className={'fm-chart__swatch fm-chart__bar--' + (s.tone || 'ink')} />{s.label}</li>
          ))}
        </ul>
      ) : null}
      <div className="fm-chart__plot" style={{ height }} aria-hidden="true">
        {ticks.map((t) => (
          <div key={t} className="fm-chart__tick" style={{ bottom: t * 100 + '%' }}><span>{fmt(max * t)}</span></div>
        ))}
        <div className={cx('fm-chart__cols', !stacked && 'is-grouped')}>
          {data.map((d, i) => (
            <div key={i} className="fm-chart__col">
              {series.map((s) => (
                <div key={s.key} className={'fm-chart__bar fm-chart__bar--' + (s.tone || 'ink')} style={{ height: ((Number(d[s.key]) || 0) / max) * 100 + '%' }} title={(s.label ? s.label + ' : ' : '') + fmt(Number(d[s.key]) || 0)} />
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="fm-chart__labels" aria-hidden="true">
        {data.map((d, i) => <span key={i}>{d.label}</span>)}
      </div>
      <table className="fm-sr">
        {label ? <caption>{label}</caption> : null}
        <thead><tr><th scope="col" />{series.map((s) => <th key={s.key} scope="col">{s.label || 'Valeur'}</th>)}</tr></thead>
        <tbody>
          {data.map((d, i) => (
            <tr key={i}><th scope="row">{d.label}</th>{series.map((s) => <td key={s.key}>{fmt(Number(d[s.key]) || 0)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/* ---------- Mise en page ---------- */

export function AppShell({ nav, className, children, ...rest }) {
  return (
    <div {...rest} className={cx('fm-app', !nav && 'fm-app--plain', className)}>
      <div className="fm-app__frame">
        {nav ? <div className="fm-app__nav">{nav}</div> : null}
        <main className="fm-app__main">{children}</main>
      </div>
    </div>
  );
}

export function Grid({ min = 220, gap = 4, className, style, children, ...rest }) {
  return (
    <div {...rest} className={cx('fm-grid', className)} style={{ '--fm-grid-min': typeof min === 'number' ? min + 'px' : min, gap: 'var(--space-' + gap + ')', ...style }}>
      {children}
    </div>
  );
}
