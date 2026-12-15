import React from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '../design-system/Formule.jsx';

// Panneau latéral : arrive par la droite et prend toute la hauteur (préférence de Nigel aux fenêtres centrées).
// Même usage que Modal : titre, description, contenu, pied avec les boutons. Rendu dans <body> pour pouvoir s'empiler.
export function Panel({ title, description, footer, size = 'md', onClose, children }: {
  title: React.ReactNode; description?: React.ReactNode; footer?: React.ReactNode; size?: 'sm' | 'md' | 'lg';
  onClose?: () => void; children?: React.ReactNode;
}) {
  const titleId = React.useId();
  const box = React.useRef<HTMLDivElement>(null);
  const close = React.useRef(onClose);
  close.current = onClose;
  React.useEffect(() => {
    box.current?.focus();   // une seule fois, à l'ouverture
    const onKey = (e: KeyboardEvent) => {
      // Échap ne ferme que le panneau du dessus
      if (e.key === 'Escape' && close.current && box.current?.parentElement === document.body.lastElementChild) close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return createPortal(
    <div className="app-panel__scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && onClose) onClose(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className={`app-panel app-panel--${size}`}>
        <header className="app-panel__head">
          <div>
            <h2 id={titleId} className="app-panel__title">{title}</h2>
            {description ? <p className="app-panel__desc">{description}</p> : null}
          </div>
          {onClose ? <IconButton icon="x" label="Fermer" variant="ghost" onClick={onClose} /> : null}
        </header>
        <div className="app-panel__body">{children}</div>
        {footer ? <footer className="app-panel__foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}
